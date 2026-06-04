// connect-granola: out-of-band paste-key connect for local dev.
//
// Granola is a key-paste connector (no OAuth): the user generates a grn_ key in the Granola desktop
// app (Settings -> Connectors -> API keys) and pastes it. This script validates the key with a live
// ping, writes it to the vault, and creates the READY Credential / ProviderConnection /
// ProviderAccount + brain Connection rows for the seeded workspace, so the generic sync loop
// (buildLiveSyncEffects -> buildGranolaConnector) ingests the workspace's Granola meetings. The row
// creation MIRRORS connect-gmail.ts (and the production callback): the os-0 workspace-scoped
// findFirst + update-by-id / create split, never an upsert on the workspaceId-less unique key.
//
// RUN:
//   export GRANOLA_API_KEY=grn_...
//   npx tsx scripts/dev/connect-granola.ts
//   # then sync it (sync-tick is generic over connection type):
//   npx tsx scripts/dev/sync-tick.ts --connection <printed brainConnectionId>
//
// Idempotent: re-connecting updates the same rows. No em dashes (CLAUDE.md).

// Load .env.local before importing @connectai/database (the prisma singleton reads DATABASE_URL at
// construction with no fallback). Everything that transitively imports @connectai/database (the prisma
// client, the vault, the @connectai/connections barrel) is dynamically imported AFTER requireEnv.
import { requireEnv } from "./load-env-local.js";

const WORKSPACE_ID = "wsp_seed_default";
const GRANOLA_CONNECTOR_KEY = "granola";
// One Granola account per workspace for MVP; a stable externalAccountId for the unique key.
const EXTERNAL_ACCOUNT_ID = "granola";
const ACCOUNT_URL = "https://notes.granola.ai";

function fail(message: string): never {
  console.error(`[connect-granola] ${message}`);
  process.exit(1);
}

async function main(): Promise<void> {
  requireEnv("DATABASE_URL");
  const apiKey = process.env["GRANOLA_API_KEY"]?.trim();
  if (!apiKey) {
    fail(
      "GRANOLA_API_KEY is not set. Generate a key in the Granola desktop app " +
        "(Settings -> Connectors -> API keys), then: export GRANOLA_API_KEY=grn_...",
    );
  }

  const { createGranolaTransport } = await import("@connectai/connections");
  const { saveCredential } = await import("@connectai/vault");
  const { prisma, runWithWorkspace, CredentialType, ExternalProvider, ProviderAccountKind } =
    await import("@connectai/database");

  // Validate the key with a live ping. Best-effort: warn but still create the rows if the ping fails
  // (e.g. no network), so the connection exists; the first healthCheck / sync surfaces a bad key.
  const ping = await createGranolaTransport({ apiKey }).ping();
  if (ping.ok) {
    console.log("[connect-granola] key validated (ping ok).");
  } else {
    console.warn(
      `[connect-granola] WARN key ping failed (${ping.error.code}: ${ping.error.message}). ` +
        "Creating the connection anyway; the first sync healthCheck will flag an invalid key.",
    );
  }

  const credentialLabel = `${GRANOLA_CONNECTOR_KEY}:default`;
  const displayName = "Granola";

  // saveCredential: upserts the Credential metadata row + writes the api-key payload to the vault
  // under cred_<id>. The DB row never holds the key (database rules section 5).
  const credential = await saveCredential(WORKSPACE_ID, credentialLabel, CredentialType.API_KEY, {
    provider: GRANOLA_CONNECTOR_KEY,
    apiKey,
  });
  console.log(`[connect-granola] vault: wrote cred_${credential.id}`);

  const connection = await prisma.providerConnection.upsert({
    where: {
      workspaceId_provider: { workspaceId: WORKSPACE_ID, provider: ExternalProvider.GRANOLA },
    },
    create: {
      workspaceId: WORKSPACE_ID,
      provider: ExternalProvider.GRANOLA,
      status: "READY",
      accountLabel: displayName,
      accountUrl: ACCOUNT_URL,
      credentialId: credential.id,
      metadata: { source: "connect-granola-script" },
    },
    update: {
      status: "READY",
      accountLabel: displayName,
      accountUrl: ACCOUNT_URL,
      credentialId: credential.id,
      metadata: { source: "connect-granola-script" },
    },
    select: { id: true },
  });

  // ProviderAccount: workspace-scoped findFirst + update-by-id / create (os-0 split).
  const existing = await prisma.providerAccount.findFirst({
    where: {
      workspaceId: WORKSPACE_ID,
      connectionId: connection.id,
      kind: ProviderAccountKind.GRANOLA_NOTES,
      externalAccountId: EXTERNAL_ACCOUNT_ID,
    },
    select: { id: true },
  });
  let providerAccountId: string;
  if (existing) {
    const updated = await prisma.providerAccount.update({
      where: { id_workspaceId: { id: existing.id, workspaceId: WORKSPACE_ID } },
      data: {
        credentialId: credential.id,
        status: "READY",
        displayName,
        accountUrl: ACCOUNT_URL,
        metadata: { source: "connect-granola-script" },
        lastError: null,
      },
      select: { id: true },
    });
    providerAccountId = updated.id;
  } else {
    const created = await prisma.providerAccount.create({
      data: {
        workspaceId: WORKSPACE_ID,
        connectionId: connection.id,
        credentialId: credential.id,
        provider: ExternalProvider.GRANOLA,
        kind: ProviderAccountKind.GRANOLA_NOTES,
        status: "READY",
        externalAccountId: EXTERNAL_ACCOUNT_ID,
        displayName,
        accountUrl: ACCOUNT_URL,
        metadata: { source: "connect-granola-script" },
        lastError: null,
      },
      select: { id: true },
    });
    providerAccountId = created.id;
  }

  // Ensure the brain Connection (connectorType 'granola', READY) so the generic sync tick picks it up.
  const connectorType = await prisma.connectorType.findUnique({
    where: { key: GRANOLA_CONNECTOR_KEY },
    select: { id: true },
  });
  if (!connectorType) {
    fail("missing connectorType 'granola'. Run the seed first: npm run db:seed -w @connectai/database");
  }
  const brainConnectionId = await runWithWorkspace(WORKSPACE_ID, async () => {
    const existingConn = await prisma.connection.findFirst({
      where: { workspaceId: WORKSPACE_ID, connectorTypeId: connectorType.id },
      select: { id: true },
    });
    if (existingConn) {
      await prisma.connection.update({
        where: { id: existingConn.id },
        data: { status: "READY" },
      });
      return existingConn.id;
    }
    const created = await prisma.connection.create({
      data: {
        workspaceId: WORKSPACE_ID,
        connectorTypeId: connectorType.id,
        status: "READY",
        config: {},
      },
      select: { id: true },
    });
    return created.id;
  });

  await prisma.$disconnect();

  console.log("");
  console.log("[connect-granola] OK. Connected:");
  console.log(
    JSON.stringify(
      {
        workspaceId: WORKSPACE_ID,
        providerConnectionId: connection.id,
        providerAccountId,
        credentialId: credential.id,
        brainConnectionId,
      },
      null,
      2,
    ),
  );
  console.log("");
  console.log(`Next: npx tsx scripts/dev/sync-tick.ts --connection ${brainConnectionId}`);
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
