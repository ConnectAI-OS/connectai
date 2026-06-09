// ingest-calendar (M6): take the F5 CalendarConnector LIVE and ingest a recent
// window of calendar events through the SAME M1 derive pipeline as Gmail.
//
// Flow:
//   1. resolve the seeded workspace's READY GOOGLE_CALENDAR ProviderAccount + its
//      vault credential,
//   2. refresh a live Google access token (the same refresh the connector uses),
//   3. PRE-COMPUTE the derived lines for the window via the live CalendarTransport:
//      the connector's synthesize is SYNCHRONOUS but the local-model summarization
//      is async, so we drain the window, run the async no-PII synthesizer per event
//      into a cache, then hand the connector a cache-backed synchronous synthesize
//      (the connector body is NOT modified; it trusts the string it is handed),
//   4. read({ kind: 'calendar.event', timeMin, timeMax }) -> LakeRecords with the
//      real derived lines,
//   5. ingest via ingestRecords (the shared chunk/embed/fact/entity/summary path)
//      under runWithWorkspace, and stamp lastSyncAt.
// After this, /query answers over Gmail AND Calendar with citations from both.
//
// PRIVACY: only the connector's DERIVED summary feeds the durable rows; the raw
// event title/description + attendee names/addresses are synthesize-and-discarded
// (the connector drops attendee PII into the one-way participantsHash). Every write
// runs inside runWithWorkspace.
//
// RUN (after connecting Calendar via browser OAuth; needs Ollama up,
// COBRAIN_INFERENCE_PROVIDER=ollama):
//   npx tsx scripts/dev/ingest-calendar.ts [--days 30]
//
// No em dashes (CLAUDE.md).

import { requireEnv } from "./load-env-local.js";

const WORKSPACE_ID = "wsp_seed_default";
// The seeded ConnectorType.key (prisma/seed.ts) and the derived-row connectorId
// namespace, both "google_calendar" (underscore), consistent with how Gmail uses
// connectorId "gmail" = its ConnectorType.key. NOTE: "google-calendar" (hyphen)
// is the OAuth provider SLUG (the F4 route + OAUTH_CONFIG), a DISTINCT identifier.
// Using the slug here previously broke the connectorType lookup (live ingest failed).
const CALENDAR_CONNECTOR_KEY = "google_calendar";

function resolveDays(): number {
  const idx = process.argv.indexOf("--days");
  const raw = idx >= 0 ? Number(process.argv[idx + 1]) : NaN;
  return Number.isFinite(raw) && raw > 0 ? raw : 30;
}

/**
 * S4: days to ingest FORWARD of now (default 0 = backward-only, the historical default). With
 * `--forward-days N` the window is [now - days, now + N], so future calendar events (e.g. "what
 * meetings do I have coming up over the next two weeks") become ingested, dated, recallable Chunks.
 */
function resolveForwardDays(): number {
  const idx = process.argv.indexOf("--forward-days");
  const raw = idx >= 0 ? Number(process.argv[idx + 1]) : NaN;
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

async function main(): Promise<void> {
  requireEnv("DATABASE_URL");
  const days = resolveDays();

  const { prisma, runWithWorkspace } = await import("@connectai/database");
  const { readSecret } = await import("@connectai/vault");
  const { buildServerConnectors, createCalendarTransport, refreshGoogleAccessToken } =
    await import("@connectai/connections");
  const {
    dispatchLLMCall,
    embed: inferenceEmbed,
    embedRaw: inferenceEmbedRaw,
    governedRawEnabled,
  } = await import("@connectai/inference");
  const { buildBrainSinks } = await import(
    "../../apps/api/src/application/services/ingest/brain-sinks.js"
  );
  const { ingestRecords } = await import(
    "../../apps/api/src/application/services/ingest/ingest-records.js"
  );
  const { makeOllamaCalendarSynthesize, precomputeCalendarSynthesisCache } =
    await import("../../apps/api/src/application/services/ingest/calendar-synthesize.js");

  const account = await prisma.providerAccount.findFirst({
    where: {
      workspaceId: WORKSPACE_ID,
      provider: "GOOGLE_CALENDAR",
      kind: "GOOGLE_CALENDAR",
      status: "READY",
    },
    select: { id: true, externalAccountId: true, credentialId: true, connection: { select: { credentialId: true } } },
    orderBy: { createdAt: "desc" },
  });
  if (!account) {
    console.error(
      "[ingest-calendar] no READY Google Calendar account for " +
        WORKSPACE_ID +
        ". Connect Calendar via the browser OAuth flow first (GET /oauth/google-calendar/authorize).",
    );
    await prisma.$disconnect();
    process.exit(1);
  }

  const connectorType = await prisma.connectorType.findUnique({
    where: { key: CALENDAR_CONNECTOR_KEY },
    select: { id: true },
  });
  if (!connectorType) {
    console.error(`[ingest-calendar] missing connectorType '${CALENDAR_CONNECTOR_KEY}'. Seed it first (npm run db:seed).`);
    await prisma.$disconnect();
    process.exit(1);
  }

  const brainConnectionId = await runWithWorkspace(WORKSPACE_ID, async () => {
    const existing = await prisma.connection.findFirst({
      where: { workspaceId: WORKSPACE_ID, connectorTypeId: connectorType.id },
      select: { id: true },
    });
    if (existing) return existing.id;
    const created = await prisma.connection.create({
      data: { workspaceId: WORKSPACE_ID, connectorTypeId: connectorType.id, status: "READY", config: {} },
      select: { id: true },
    });
    return created.id;
  });

  // S4: extend the window forward by --forward-days so upcoming events are ingested too.
  const forwardDays = resolveForwardDays();
  const now = new Date();
  const timeMax = new Date(now.getTime() + forwardDays * 24 * 60 * 60 * 1000);
  const timeMin = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

  // Resolve a live access token (the same refresh the connector uses) for the
  // pre-compute pass.
  const credentialId = account.credentialId ?? account.connection?.credentialId;
  if (!credentialId) {
    console.error("[ingest-calendar] account has no credential.");
    await prisma.$disconnect();
    process.exit(1);
  }
  const secret = JSON.parse(await readSecret(`cred_${credentialId}`)) as { refreshToken: string };
  const refreshed = await refreshGoogleAccessToken({
    provider: "google-calendar",
    refreshToken: secret.refreshToken,
  });
  if (!refreshed.ok) {
    console.error(`[ingest-calendar] token refresh failed: ${refreshed.error.code}`);
    await prisma.$disconnect();
    process.exit(1);
  }

  // PRE-COMPUTE the derived lines for the window via the live transport.
  const cal = makeOllamaCalendarSynthesize({ workspaceId: WORKSPACE_ID, dispatch: (i) => dispatchLLMCall(i) });
  const transport = createCalendarTransport();
  const cache = await precomputeCalendarSynthesisCache({
    transport,
    accessToken: refreshed.data.accessToken,
    timeMin: timeMin.toISOString(),
    timeMax: timeMax.toISOString(),
    synthesizeAsync: cal.synthesizeAsync,
  });

  // Build the connectors with the cache-backed synchronous synthesize, then read.
  const built = await buildServerConnectors({
    workspaceId: WORKSPACE_ID,
    providerAccountId: account.id,
    calendarSynthesize: cal.toSync(cache),
  });
  if (!built.ok) {
    console.error(`[ingest-calendar] could not build connectors: ${built.error.code}: ${built.error.message}`);
    await prisma.$disconnect();
    process.exit(1);
  }

  const read = await built.data.calendar.read({
    kind: "calendar.event",
    workspaceId: WORKSPACE_ID,
    providerAccountId: account.id,
    timeMin: timeMin.toISOString(),
    timeMax: timeMax.toISOString(),
  });
  if (!read.ok) {
    console.error(`[ingest-calendar] calendar read failed: ${read.error.code}: ${read.error.message}`);
    await prisma.$disconnect();
    process.exit(1);
  }

  console.log(
    `[ingest-calendar] calendar: ${account.externalAccountId}; events in window: ${read.data.records.length}`,
  );

  // GOVERNED-RAW gate. This MIRRORS apps/loop-svc liveEmbedRawIfEnabled (the gmail/sync path's shared
  // helper): same default-on kill-switch (governedRawEnabled()). It is re-expressed inline here only
  // because the calendar dev path goes through ingestRecords, not the loop-svc sync seam, so it cannot
  // import that helper as-is. Keep the two in lockstep if the gating contract changes.
  const rawEnabled = governedRawEnabled();
  console.log(`[ingest-calendar] governed-raw embedder ${rawEnabled ? "ENABLED" : "disabled"}`);

  const sinks = buildBrainSinks({ prisma, workspaceId: WORKSPACE_ID, connectionId: brainConnectionId });
  const started = Date.now();
  const result = await runWithWorkspace(WORKSPACE_ID, () =>
    ingestRecords({
      workspaceId: WORKSPACE_ID,
      connectorId: CALENDAR_CONNECTOR_KEY,
      records: read.data.records,
      dispatch: (input) => dispatchLLMCall(input),
      embed: (input) => inferenceEmbed({ workspaceId: input.workspaceId, texts: input.texts }),
      // GOVERNED-RAW: thread the raw embedder so Calendar rawChunks land as durable Chunk.rawText
      // (default-on flag, gated by rawEnabled above). Without this the dev ingest would be derived-only
      // and not raw-queryable.
      ...(rawEnabled
        ? {
            embedRaw: (input) =>
              inferenceEmbedRaw({ workspaceId: input.workspaceId, texts: input.texts }),
          }
        : {}),
      sinks,
      onWarn: (m) => console.warn(`[ingest-calendar] WARN ${m}`),
    }),
  );

  await runWithWorkspace(WORKSPACE_ID, () =>
    prisma.connection.updateMany({
      where: { id: brainConnectionId, workspaceId: WORKSPACE_ID },
      data: { lastSyncAt: new Date() },
    }),
  );

  await prisma.$disconnect();

  if (!result.ok) {
    console.error(`[ingest-calendar] failed: ${result.error.code}: ${result.error.message}`);
    process.exit(1);
  }
  console.log(`[ingest-calendar] OK in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
  console.log(JSON.stringify(result.data, null, 2));
  console.log("[ingest-calendar] Next: ask /query a question spanning email + calendar.");
}

main().catch((e: unknown) => {
  console.error("[ingest-calendar] threw:", e instanceof Error ? (e.stack ?? e.message) : e);
  process.exit(1);
});
