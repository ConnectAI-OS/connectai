// Integration: Calendar LIVE + CROSS-SOURCE (M6, TASK-2, REQ-U1, AC-2).
//
// Against a throwaway pgvector + a STUBBED Calendar transport (deterministic, no
// live Google, no Ollama): ingest a fixture calendar event AND a fixture Gmail
// thread into ws-acme through the SAME M1 derive pipeline (ingestRecords), then:
//   1. run the M1 durable-write privacy assertion and prove ZERO forbidden fields
//      (no raw event title/description/notes, no attendee names/addresses durable),
//   2. run a cross-source routeAndAnswer whose grounding spans BOTH sources and
//      assert the answer carries citations from BOTH GMAIL and GOOGLE_CALENDAR
//      breadcrumbs (the cross-source citation join).
//
// The calendar synthesize is the REAL makeOllamaCalendarSynthesize, driven by a
// STUB dispatch (so the durable derived line is the no-PII synthesized line, the
// durable-boundary enforcer, without a live model). The connector body is NOT
// modified: it is handed the cache-backed synchronous synthesize.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { ok, type AppResult } from "@connectai/result";
import { CalendarConnector } from "@connectai/connections";
import type { AppContext } from "../../src/application/context.js";
import { assertNoForbiddenDurableFields } from "../privacy/durable-write-assertion.js";
import {
  makeOllamaCalendarSynthesize,
  precomputeCalendarSynthesisCache,
  type CalendarListTransport,
} from "../../src/application/services/ingest/calendar-synthesize.js";
import { ingestRecords } from "../../src/application/services/ingest/ingest-records.js";
import { fixtureThemeVector } from "../eval/fixture-brain.js";

const CONTAINER_NAME = `connectai-m6xsrc-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 59700 + Math.floor(Math.random() * 200);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

// The RAW values that must NEVER reach a durable row (the privacy assertion plants
// them). The calendar event's raw title + description + an attendee name/address.
const RAW_EVENT_TITLE = "Acme x Initech contract renewal sync";
const RAW_EVENT_DESCRIPTION =
  "Discuss the renewal terms and pricing for the annual Initech contract before Q3.";
const RAW_ATTENDEE_NAME = "Bob Vendor";
const RAW_ATTENDEE_EMAIL = "bob.vendor@initech.example.com";
// The RAW Gmail-side values (already synthesized away by the connector; the derived
// LakeRecord we ingest carries only derived text). Planted into the assertion.
const RAW_GMAIL_BODY =
  "Hi team, confirming the budget for the renewal is approved at the agreed figure.";
const RAW_GMAIL_SUBJECT = "Re: Initech renewal budget";

let prisma: import("@connectai/database").PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
let workspaceId: string;
let connectionId: string;
let routeAndAnswer: typeof import("../../src/application/services/query/router.js").routeAndAnswer;
let routerDeps: import("../../src/application/services/query/router.js").RouterDeps;

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}
async function waitForPostgres(): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      sh(`docker exec ${CONTAINER_NAME} pg_isready -U postgres`);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error("Postgres did not become ready within 60s");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

function ctxFor(ws: string): AppContext {
  return {
    requestId: `req_${randomUUID().slice(0, 8)}`,
    actor: { userId: "usr_test", workspaceId: ws },
    now: new Date("2026-06-01T00:00:00Z"),
  };
}

// A stub Calendar transport returning ONE event with raw title/description/attendees.
const eventsPayload = {
  items: [
    {
      id: "evt-renewal-1",
      status: "confirmed",
      summary: RAW_EVENT_TITLE,
      description: RAW_EVENT_DESCRIPTION,
      start: { dateTime: "2026-06-20T15:00:00Z" },
      end: { dateTime: "2026-06-20T16:00:00Z" },
      htmlLink: "https://calendar.google.com/event?eid=evt-renewal-1",
      attendees: [
        { email: RAW_ATTENDEE_EMAIL, displayName: RAW_ATTENDEE_NAME },
        { email: "owner@acme.example.com", displayName: "Acme Owner" },
      ],
    },
  ],
};

const stubTransport: CalendarListTransport & {
  insertEvent: (i: unknown) => Promise<{ ok: boolean; status: number; data: unknown }>;
} = {
  async listEvents() {
    return { ok: true, status: 200, data: eventsPayload };
  },
  async insertEvent() {
    return { ok: true, status: 200, data: { id: "x" } };
  },
};

// A stub repository for the connector (getAccountAccessToken).
const stubRepository = {
  async getAccountAccessToken(): Promise<AppResult<string>> {
    return ok("stub-access-token");
  },
};

// A deterministic synthesize dispatch: returns a NON-verbatim derived line that does
// NOT echo the raw title/description/attendee. (The connector trusts this output.)
const stubDispatch = async (input: {
  system: string;
  messages: ReadonlyArray<{ content: string }>;
}): Promise<AppResult<{ finalText: string }>> => {
  void input;
  // A derived, no-PII summary referring to parties by role only.
  return ok({
    finalText:
      "A vendor renewal planning session is scheduled to align on annual contract terms before Q3.",
  });
};

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=cobrain_test ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";

  sh(`DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`);
  sh(
    `DATABASE_URL='${DB_URL}' npx prisma db execute --file ../../packages/database/prisma/manual-indexes.sql --schema ../../packages/database/prisma/schema.prisma`,
  );

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);
  runWithWorkspace = db.runWithWorkspace;

  // Seed a workspace + a calendar Connection.
  const connectorType = await prisma.connectorType.create({
    data: { key: "google-calendar", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Google Calendar" },
  });
  const ws = await prisma.workspace.create({ data: { name: "Acme" } });
  workspaceId = ws.id;
  const conn = await prisma.connection.create({
    data: { workspaceId, connectorTypeId: connectorType.id, status: "READY", config: {} },
  });
  connectionId = conn.id;

  // Point the query-tool bodies at the throwaway client + a deterministic embedder
  // keyed on the renewal theme so the cross-source semantic query is hermetic.
  const deps = await import("../../src/application/services/query/tools/runtime-deps.js");
  deps.__setQueryPrismaForTests(prisma);
  deps.__setQueryEmbedderForTests((_ws, _query) =>
    Promise.resolve(fixtureThemeVector("vendor_contract")),
  );

  const toolbus = await import("@connectai/tool-bus");
  const tools = await import("../../src/application/services/query/tools/index.js");
  toolbus.__resetRegistryForTests();
  tools.registerQueryToolBodies();

  // A seeded router dispatch: route the cross-source question to semantic_search and
  // compose an answer citing EVERY evidence id (so citations from both providers ride).
  routerDeps = {
    dispatchLLM: async (input) => {
      const text = input.messages.map((m) => m.content).join("\n");
      if (input.system.includes("query ROUTER")) {
        return {
          ok: true,
          data: {
            finalText: JSON.stringify({
              intent: "trivial",
              steps: [{ tool: "semantic_search", args: { query: "Initech renewal", topK: 10 } }],
            }),
            finishReason: "end_turn",
            contractOk: true,
            contractRetries: 0,
          },
        };
      }
      const lines = Array.from(
        text.matchAll(/\[([A-Za-z0-9_:.-]+)\]\s+([^\n]+)/g),
        (mm) => `${(mm[2] as string).trim()} [${mm[1]}]`,
      );
      return {
        ok: true,
        data: {
          finalText: lines.length > 0 ? lines.join(" ") : "INSUFFICIENT_EVIDENCE",
          finishReason: "end_turn",
          contractOk: true,
          contractRetries: 0,
        },
      };
    },
  };
  routeAndAnswer = (await import("../../src/application/services/query/router.js")).routeAndAnswer;

  // ---- INGEST: one Calendar event (via the connector + the real synthesize) + one
  // Gmail thread (a derived LakeRecord), both into ws-acme, through ingestRecords.
  const { buildBrainSinks } = await import("../../src/application/services/ingest/brain-sinks.js");
  const { embed: _embed } = await import("@connectai/inference");
  void _embed;

  // Deterministic embed: theme vendor_contract for every chunk so the dense leg
  // returns both providers' chunks for the renewal query.
  const stubEmbed = async (e: { texts: readonly string[] }) =>
    ok({
      vectors: e.texts.map(() => fixtureThemeVector("vendor_contract")),
      model: "mxbai-embed-large",
      dimensions: 1024,
    });

  const cal = makeOllamaCalendarSynthesize({ workspaceId, dispatch: stubDispatch });
  const cache = await precomputeCalendarSynthesisCache({
    transport: stubTransport,
    accessToken: "stub-access-token",
    timeMin: "2026-06-01T00:00:00Z",
    timeMax: "2026-07-01T00:00:00Z",
    synthesizeAsync: cal.synthesizeAsync,
  });
  const connector = new CalendarConnector({
    repository: stubRepository,
    transport: stubTransport,
    synthesize: cal.toSync(cache),
  });
  const calRead = await connector.read({
    kind: "calendar.event",
    workspaceId,
    providerAccountId: "stub-account",
    timeMin: "2026-06-01T00:00:00Z",
    timeMax: "2026-07-01T00:00:00Z",
  });
  if (!calRead.ok) throw new Error(`calendar read failed: ${calRead.error.code}`);

  // GOVERNED-RAW (S3): retrieval is RAW-ONLY, so each record must carry a governed
  // `rawChunks` payload (the durable Chunk.rawText substrate) to be retrievable. The
  // calendar connector output does not include rawChunks (S2 landed rawChunks on the
  // Gmail seam only), so we attach a fixture raw chunk to the calendar records here
  // for the cross-source retrieval to span both providers under raw-only recall.
  const calRecordsWithRaw = calRead.data.records.map((r) => ({
    ...r,
    rawChunks: [
      {
        text:
          "Calendar invite: Initech annual renewal review. We will confirm the renewal budget at the agreed figure for the annual Initech contract.",
        seq: 0,
      },
    ],
  }));

  // A Gmail-side derived LakeRecord (the connector synthesized) carrying a governed
  // raw chunk so it lands in Chunk.rawText and is retrievable by the raw-only legs.
  const gmailRecord = {
    connectorId: "gmail",
    kind: "email.thread",
    derived:
      "An email thread confirms the budget for the annual Initech renewal is approved at the agreed figure.",
    rawChunks: [
      {
        text:
          "Confirming the budget for the annual Initech renewal is approved at the agreed figure. Proceeding with the renewal.",
        seq: 0,
      },
    ],
    breadcrumb: {
      provider: "GMAIL",
      externalId: "thread-renewal-1",
      permalink: "https://mail.google.com/mail/u/0/#all/thread-renewal-1",
    },
    occurredAt: new Date("2026-06-18T12:00:00Z"),
    participantsHash: "ph_renewal",
  };

  const sinks = buildBrainSinks({ prisma, workspaceId, connectionId });

  // Calendar ingest (governed-raw: embedRaw wired so rawChunks land as Chunk.rawText
  // + embeddingSource='raw').
  const calIngest = await runWithWorkspace(workspaceId, () =>
    ingestRecords({
      workspaceId,
      connectorId: "google-calendar",
      records: calRecordsWithRaw,
      dispatch: async () => ok({ finalText: "[]" }), // no extra facts from the calendar chunk
      embed: stubEmbed,
      embedRaw: stubEmbed,
      sinks,
    }),
  );
  if (!calIngest.ok) throw new Error(`calendar ingest failed: ${calIngest.error.code}`);

  // Gmail ingest (same pipeline, governed-raw).
  const gmailIngest = await runWithWorkspace(workspaceId, () =>
    ingestRecords({
      workspaceId,
      connectorId: "gmail",
      records: [gmailRecord],
      dispatch: async () => ok({ finalText: "[]" }),
      embed: stubEmbed,
      embedRaw: stubEmbed,
      sinks,
    }),
  );
  if (!gmailIngest.ok) throw new Error(`gmail ingest failed: ${gmailIngest.error.code}`);
}, 180_000);

afterAll(async () => {
  try {
    const deps = await import("../../src/application/services/query/tools/runtime-deps.js");
    deps.__setQueryPrismaForTests(null);
    deps.__setQueryEmbedderForTests(null);
  } catch {
    /* ignore */
  }
  try {
    if (prisma) await prisma.$disconnect();
  } catch {
    /* ignore */
  }
  try {
    sh(`docker stop ${CONTAINER_NAME}`);
  } catch {
    /* ignore */
  }
});

describe("Calendar live + cross-source (TASK-2, REQ-U1)", () => {
  it("the durable-write privacy assertion passes (0 forbidden: no raw title/description/notes, no attendee name/address)", async () => {
    await expect(
      assertNoForbiddenDurableFields({
        prisma,
        workspaceId,
        raw: {
          bodies: [RAW_EVENT_DESCRIPTION, RAW_GMAIL_BODY],
          subjects: [RAW_EVENT_TITLE, RAW_GMAIL_SUBJECT],
          names: [RAW_ATTENDEE_NAME],
          addresses: [RAW_ATTENDEE_EMAIL],
        },
      }),
    ).resolves.toBeUndefined();
  });

  it("both providers landed as Episodes with the right kind", async () => {
    const episodes = await prisma.episode.findMany({
      where: { workspaceId },
      select: { provider: true, kind: true },
    });
    const providers = episodes.map((e) => e.provider).sort();
    expect(providers).toContain("GMAIL");
    expect(providers).toContain("GOOGLE_CALENDAR");
    const calEp = episodes.find((e) => e.provider === "GOOGLE_CALENDAR");
    expect(calEp?.kind).toBe("CALENDAR_EVENT");
    const gmailEp = episodes.find((e) => e.provider === "GMAIL");
    expect(gmailEp?.kind).toBe("EMAIL_THREAD");
  });

  it("the durable calendar Chunk carries the REAL derived line, not the body-free fallback (cache hit)", async () => {
    // REGRESSION: the fixture event has attendees with email + displayName (2
    // identifiers per attendee). If the connector keyed the synthesize cache on the
    // identifier count while precompute keyed on the attendee-object count, read()
    // would emit the "(no durable summary derived)" fallback and the calendar source
    // would contribute ZERO real derived text. Assert the real synthesized line landed.
    const calChunks = await prisma.chunk.findMany({
      where: { workspaceId, episode: { provider: "GOOGLE_CALENDAR" } },
      select: { derivedText: true },
    });
    const allText = calChunks.map((c) => c.derivedText).join(" ");
    expect(allText).toContain("vendor renewal planning session");
    expect(allText).not.toContain("no durable summary derived");
  });

  it("a cross-source routeAndAnswer returns citations from BOTH GMAIL and GOOGLE_CALENDAR breadcrumbs", async () => {
    const ctx = ctxFor(workspaceId);
    const result = await runWithWorkspace(workspaceId, () =>
      routeAndAnswer(ctx, "What is happening with the Initech renewal across email and calendar?", { deps: routerDeps }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const r = result.data;
    expect(r.declined).toBe(false);
    const providers = new Set(
      r.citations
        .map((c) => (c.breadcrumb && typeof c.breadcrumb === "object"
          ? (c.breadcrumb as Record<string, unknown>)["provider"]
          : null))
        .filter((p): p is string => typeof p === "string"),
    );
    expect(providers.has("GMAIL")).toBe(true);
    expect(providers.has("GOOGLE_CALENDAR")).toBe(true);
  });
});
