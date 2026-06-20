// Integration (M8-3): disconnect a source. Asserts the acceptance:
//   1. disconnect flips ProviderConnection + ProviderAccount to NOT_CONNECTED,
//      DROPS the vault credential (the cred_<id> secret AND the Credential row),
//      and KEEPS the derived brain (the brain Connection + facts stay);
//   2. a workspace CANNOT disconnect another workspace's connection (cross-
//      workspace -> CONNECTION_NOT_FOUND, and the other workspace's rows are
//      untouched).
//
// HERMETIC: the vault uses its local-file fallback (NODE_ENV=test, no Infisical),
// isolated to a per-test LOCAL_SECRET_STORE_PATH. The seeded credential payload
// carries NO refreshToken, so the best-effort Google revoke is a no-op (no
// network): the disconnect's mandatory steps (status flip + credential drop) are
// what this asserts.
//
// No em dashes (CLAUDE.md).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CONTAINER_NAME = `connectai-m8disc-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 57100 + Math.floor(Math.random() * 200);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;
const VAULT_STORE = join(tmpdir(), `connectai-m8disc-secrets-${randomUUID().slice(0, 8)}.json`);

let prisma: import("@connectai/database").PrismaClient;
let disconnectProvider: typeof import("../../src/application/services/connections/disconnect.js").disconnectProvider;
let readSecret: typeof import("@connectai/vault").readSecret;
let writeSecret: typeof import("@connectai/vault").writeSecret;

let wsA: string;
let wsB: string;
// Workspace A: a connected Gmail with a credential + a brain fact (kept).
let pcA: string;
let paA: string;
let credAId: string;
let connAId: string;
// Workspace B: a connected Gmail (cross-workspace target).
let pcB: string;
let credBId: string;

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

beforeAll(async () => {
  // Isolate the vault local-file store for this test + supply the local-store
  // encryption key (the vault encrypts the local dev secrets at rest).
  process.env["LOCAL_SECRET_STORE_PATH"] = VAULT_STORE;
  process.env["ENCRYPTION_SECRET"] = "11".repeat(32);
  writeFileSync(VAULT_STORE, "{}", { encoding: "utf8", mode: 0o600 });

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
  disconnectProvider = (await import("../../src/application/services/connections/disconnect.js")).disconnectProvider;
  const vault = await import("@connectai/vault");
  readSecret = vault.readSecret;
  writeSecret = vault.writeSecret;

  const runWithWorkspace = db.runWithWorkspace;

  // --- Workspace A: a Gmail ConnectorType + brain Connection + a brain fact +
  // the OAuth-side ProviderConnection / ProviderAccount / Credential (READY).
  const a = await prisma.workspace.create({ data: { name: "Acme A" } });
  wsA = a.id;
  const ctA = await prisma.connectorType.create({
    data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });
  const connA = await prisma.connection.create({
    data: { workspaceId: wsA, connectorTypeId: ctA.id, status: "READY", lastSyncAt: new Date("2026-05-21T00:00:00Z"), config: {} },
  });
  connAId = connA.id;
  await runWithWorkspace(wsA, () =>
    prisma.brainFact.create({
      data: {
        workspaceId: wsA,
        factKey: "acme_contract",
        kind: "CONTEXT",
        statement: "Acme signed a contract on 2026-05-20.",
        confidence: 0.9,
        status: "APPROVED",
        validFrom: new Date("2026-05-20T00:00:00Z"),
        breadcrumb: { provider: "gmail", externalId: "msg_x", permalink: "https://x" },
      },
    }),
  );
  const credA = await prisma.credential.create({
    data: { workspaceId: wsA, type: "GMAIL_OAUTH", label: "gmail:a@acme.example.com" },
  });
  credAId = credA.id;
  // Seed the vault secret (NO refreshToken so revoke is a no-op / offline).
  await writeSecret(`cred_${credAId}`, JSON.stringify({ provider: "gmail", emailAddress: "a@acme.example.com" }));
  const pConnA = await prisma.providerConnection.create({
    data: { workspaceId: wsA, provider: "GMAIL", status: "READY", accountLabel: "Gmail - A", credentialId: credAId },
  });
  pcA = pConnA.id;
  const pAccA = await prisma.providerAccount.create({
    data: {
      workspaceId: wsA,
      connectionId: pcA,
      credentialId: credAId,
      provider: "GMAIL",
      kind: "GMAIL_MAILBOX",
      status: "READY",
      externalAccountId: "a@acme.example.com",
    },
  });
  paA = pAccA.id;

  // --- Workspace B: a Gmail ProviderConnection + Credential (the cross-workspace
  // target). A separate ConnectorType row (key must be unique per row but the
  // model keys ConnectorType by `key` globally, so reuse the same row is not
  // possible; create with a distinct key is unnecessary here since B does not
  // need a brain Connection for this test).
  const b = await prisma.workspace.create({ data: { name: "Acme B" } });
  wsB = b.id;
  const credB = await prisma.credential.create({
    data: { workspaceId: wsB, type: "GMAIL_OAUTH", label: "gmail:b@acme.example.com" },
  });
  credBId = credB.id;
  await writeSecret(`cred_${credBId}`, JSON.stringify({ provider: "gmail", emailAddress: "b@acme.example.com" }));
  const pConnB = await prisma.providerConnection.create({
    data: { workspaceId: wsB, provider: "GMAIL", status: "READY", accountLabel: "Gmail - B", credentialId: credBId },
  });
  pcB = pConnB.id;
  await prisma.providerAccount.create({
    data: {
      workspaceId: wsB,
      connectionId: pcB,
      credentialId: credBId,
      provider: "GMAIL",
      kind: "GMAIL_MAILBOX",
      status: "READY",
      externalAccountId: "b@acme.example.com",
    },
  });
}, 180_000);

afterAll(async () => {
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
  try {
    rmSync(VAULT_STORE, { force: true });
  } catch {
    /* ignore */
  }
});

describe("disconnect a source (M8-3)", () => {
  it("flips status to NOT_CONNECTED, drops the vault credential (row + secret), keeps the derived brain", async () => {
    // The secret exists before disconnect.
    await expect(readSecret(`cred_${credAId}`)).resolves.toContain("a@acme.example.com");

    const res = await disconnectProvider(prisma, { workspaceId: wsA, provider: "GMAIL" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.status).toBe("NOT_CONNECTED");
    expect(res.data.credentialDropped).toBe(true);
    expect(res.data.brainKept).toBe(true);
    // No refreshToken was stored, so the best-effort revoke was a no-op.
    expect(res.data.tokenRevoked).toBe(false);

    // OAuth-side rows are NOT_CONNECTED and the credential pointer is detached.
    const pc = await prisma.providerConnection.findUnique({ where: { id: pcA }, select: { status: true, credentialId: true } });
    expect(pc?.status).toBe("NOT_CONNECTED");
    expect(pc?.credentialId).toBeNull();
    const pa = await prisma.providerAccount.findUnique({ where: { id: paA }, select: { status: true, credentialId: true } });
    expect(pa?.status).toBe("NOT_CONNECTED");
    expect(pa?.credentialId).toBeNull();

    // The Credential row is GONE (no orphaned token).
    const cred = await prisma.credential.findUnique({ where: { id: credAId } });
    expect(cred).toBeNull();
    // The vault secret is GONE.
    await expect(readSecret(`cred_${credAId}`)).rejects.toThrow();

    // The derived brain is KEPT (default): the brain Connection + the fact stay, but the brain
    // Connection is no longer READY so sync.tick stops scheduling ingestion for this source.
    const conn = await prisma.connection.findUnique({ where: { id: connAId }, select: { id: true, status: true } });
    expect(conn).not.toBeNull();
    expect(conn?.status).toBe("NOT_CONNECTED");
    const factCount = await prisma.brainFact.count({ where: { workspaceId: wsA } });
    expect(factCount).toBeGreaterThan(0);
  });

  it("a workspace cannot reach ANOTHER workspace's connection (the scope is the session tenant; cross-workspace denied)", async () => {
    // Workspace B has a GMAIL connection. Disconnect is ALWAYS scoped to the
    // caller's workspaceId, so there is no way to target workspace B's GMAIL row
    // from another workspace: a caller in workspace A only ever resolves rows in
    // workspace A. To prove the boundary, a workspace with NO GMAIL connection
    // (a fresh workspace C) attempting to disconnect GMAIL resolves nothing in
    // scope -> CONNECTION_NOT_FOUND, and workspace B's GMAIL row is untouched.
    const db = await import("@connectai/database");
    const c = await prisma.workspace.create({ data: { name: "Acme C" } });
    const wsC = c.id;

    const res = await disconnectProvider(prisma, { workspaceId: wsC, provider: "GMAIL" });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe("CONNECTION_NOT_FOUND");

    // Workspace B's connection is UNTOUCHED (still READY, credential intact): a
    // disconnect in another workspace's scope cannot reach it.
    const pcb = await db.runWithWorkspace(wsB, () =>
      prisma.providerConnection.findFirst({ where: { id: pcB, workspaceId: wsB }, select: { status: true, credentialId: true } }),
    );
    expect(pcb?.status).toBe("READY");
    expect(pcb?.credentialId).toBe(credBId);
    const credb = await prisma.credential.findUnique({ where: { id: credBId } });
    expect(credb).not.toBeNull();
    await expect(readSecret(`cred_${credBId}`)).resolves.toContain("b@acme.example.com");
  });

  it("partial failure: a failed vault deleteSecret returns CREDENTIAL_DROP_INCOMPLETE (NOT a false disconnect), and a retry completes the drop", async () => {
    // Seed a fresh connected Gmail (workspace D) so this test is independent of
    // the happy-path drop above.
    const d = await prisma.workspace.create({ data: { name: "Acme D" } });
    const wsD = d.id;
    const credD = await prisma.credential.create({
      data: { workspaceId: wsD, type: "GMAIL_OAUTH", label: "gmail:d@acme.example.com" },
    });
    const credDId = credD.id;
    await writeSecret(`cred_${credDId}`, JSON.stringify({ provider: "gmail", emailAddress: "d@acme.example.com" }));
    const pConnD = await prisma.providerConnection.create({
      data: { workspaceId: wsD, provider: "GMAIL", status: "READY", accountLabel: "Gmail - D", credentialId: credDId },
    });
    const pcD = pConnD.id;
    const pAccD = await prisma.providerAccount.create({
      data: {
        workspaceId: wsD,
        connectionId: pcD,
        credentialId: credDId,
        provider: "GMAIL",
        kind: "GMAIL_MAILBOX",
        status: "READY",
        externalAccountId: "d@acme.example.com",
      },
    });
    const paD = pAccD.id;

    // Inject a deleteSecret that throws: simulate the vault being unreachable
    // exactly when we try to drop the cred_<id> secret.
    const failingDeleteSecret = async (_key: string): Promise<void> => {
      throw new Error("vault unreachable (injected)");
    };

    const failed = await disconnectProvider(prisma, {
      workspaceId: wsD,
      provider: "GMAIL",
      deleteSecretFn: failingDeleteSecret,
    });

    // It returns the non-OK CREDENTIAL_DROP_INCOMPLETE result (502), NOT success.
    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.error.code).toBe("CREDENTIAL_DROP_INCOMPLETE");
    expect(failed.error.statusHint).toBe(502);

    // The connection is NOT left in a false "disconnected" state: the OAuth rows
    // are STILL READY, the credential pointer + row are intact, and the live
    // vault secret SURVIVES (the orphaned-token risk is visible, not hidden).
    const pcStill = await prisma.providerConnection.findUnique({
      where: { id: pcD },
      select: { status: true, credentialId: true },
    });
    expect(pcStill?.status).toBe("READY");
    expect(pcStill?.credentialId).toBe(credDId);
    const paStill = await prisma.providerAccount.findUnique({
      where: { id: paD },
      select: { status: true, credentialId: true },
    });
    expect(paStill?.status).toBe("READY");
    expect(paStill?.credentialId).toBe(credDId);
    const credStill = await prisma.credential.findUnique({ where: { id: credDId } });
    expect(credStill).not.toBeNull();
    await expect(readSecret(`cred_${credDId}`)).resolves.toContain("d@acme.example.com");

    // RETRY with the failure cleared (the real deleteSecret): the drop now
    // completes cleanly.
    const retry = await disconnectProvider(prisma, { workspaceId: wsD, provider: "GMAIL" });
    expect(retry.ok).toBe(true);
    if (!retry.ok) return;
    expect(retry.data.status).toBe("NOT_CONNECTED");
    expect(retry.data.credentialDropped).toBe(true);

    const pcDone = await prisma.providerConnection.findUnique({
      where: { id: pcD },
      select: { status: true, credentialId: true },
    });
    expect(pcDone?.status).toBe("NOT_CONNECTED");
    expect(pcDone?.credentialId).toBeNull();
    const credGone = await prisma.credential.findUnique({ where: { id: credDId } });
    expect(credGone).toBeNull();
    await expect(readSecret(`cred_${credDId}`)).rejects.toThrow();
  });
});
