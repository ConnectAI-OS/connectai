import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ok } from "@connectai/result";
import type { Connector } from "@connectai/connectors-core";
import type { ExternalProvider } from "@connectai/database";

const CONTAINER_NAME = `connectai-github-connect-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 57300 + Math.floor(Math.random() * 200);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;
const VAULT_STORE = join(tmpdir(), `connectai-github-connect-secrets-${randomUUID().slice(0, 8)}.json`);

let prisma: import("@connectai/database").PrismaClient;
let connectGitHubInstallation: typeof import("../../src/application/services/connections/connect-github.js").connectGitHubInstallation;
let runConnectionHealthPass: typeof import("../../src/application/services/connections/health-check.js").runConnectionHealthPass;
let workspaceId: string;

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
  process.env["LOCAL_SECRET_STORE_PATH"] = VAULT_STORE;
  process.env["ENCRYPTION_SECRET"] = "22".repeat(32);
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

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);
  connectGitHubInstallation = (
    await import("../../src/application/services/connections/connect-github.js")
  ).connectGitHubInstallation;
  runConnectionHealthPass = (
    await import("../../src/application/services/connections/health-check.js")
  ).runConnectionHealthPass;

  const ws = await prisma.workspace.create({ data: { name: "Acme GitHub" } });
  workspaceId = ws.id;
  await prisma.connectorType.create({
    data: {
      key: "github",
      mechanism: "API",
      capabilities: {},
      tosRisk: "LOW",
      displayName: "GitHub",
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

describe("connectGitHubInstallation", () => {
  it("keeps only the current GitHub installation account READY", async () => {
    const validate = async () => ok(true as const);
    const saveCredentialFn: NonNullable<
      Parameters<typeof connectGitHubInstallation>[1]["saveCredentialFn"]
    > = async (workspaceIdArg, label, type) =>
      prisma.credential.upsert({
        where: { workspaceId_label: { workspaceId: workspaceIdArg, label } },
        create: { workspaceId: workspaceIdArg, label, type },
        update: { type },
        select: { id: true, label: true, type: true, createdAt: true },
      });

    const first = await connectGitHubInstallation(prisma, {
      workspaceId,
      installationId: "111",
      validate,
      saveCredentialFn,
    });
    expect(first.ok).toBe(true);

    const second = await connectGitHubInstallation(prisma, {
      workspaceId,
      installationId: "222",
      validate,
      saveCredentialFn,
    });
    expect(second.ok).toBe(true);

    let accounts = await prisma.providerAccount.findMany({
      where: { workspaceId, provider: "GITHUB" },
      select: { externalAccountId: true, status: true, credentialId: true },
      orderBy: { externalAccountId: "asc" },
    });
    expect(accounts).toMatchObject([
      { externalAccountId: "111", status: "NOT_CONNECTED", credentialId: null },
      { externalAccountId: "222", status: "READY" },
    ]);
    expect(accounts[1]?.credentialId).toBeTruthy();

    const third = await connectGitHubInstallation(prisma, {
      workspaceId,
      installationId: "111",
      validate,
      saveCredentialFn,
    });
    expect(third.ok).toBe(true);

    accounts = await prisma.providerAccount.findMany({
      where: { workspaceId, provider: "GITHUB" },
      select: { externalAccountId: true, status: true, credentialId: true },
      orderBy: { externalAccountId: "asc" },
    });
    expect(accounts).toMatchObject([
      { externalAccountId: "111", status: "READY" },
      { externalAccountId: "222", status: "NOT_CONNECTED", credentialId: null },
    ]);
    expect(accounts[0]?.credentialId).toBeTruthy();

    let probedAccountId: string | null = null;
    const healthyConnector: Connector = {
      capabilities: () => ({
        connectorId: "github",
        provider: "GITHUB",
        reads: ["issue.item"],
        actions: [],
        scopes: [],
      }),
      read: async () => ok({ records: [] }),
      act: async () => ok({ status: "FAILED" }),
      healthCheck: async () => ok({ state: "HEALTHY" as const }),
    };
    const health = await runConnectionHealthPass(workspaceId, {
      client: prisma,
      buildConnectors: async (args) => {
        if ((args.provider as ExternalProvider) === "GITHUB") {
          probedAccountId = args.providerAccountId;
        }
        return ok({ connectorId: "github", connector: healthyConnector });
      },
    });
    expect(health.ok).toBe(true);

    const active = await prisma.providerAccount.findFirst({
      where: {
        workspaceId,
        provider: "GITHUB",
        kind: "GITHUB_INSTALLATION",
        externalAccountId: "111",
      },
      select: { id: true },
    });
    expect(probedAccountId).toBe(active?.id);
  });
});
