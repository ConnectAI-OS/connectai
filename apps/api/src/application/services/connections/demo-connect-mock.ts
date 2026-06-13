// Demo-connect mode (CON-91, child of CON-89). STRICTLY env-gated mock connect for the self-host demo
// video. When COBRAIN_DEMO_CONNECT_MOCK=1 (default OFF, and NEVER set in production self-host) the
// connect services SKIP live credential validation + the vault write and instead mark the
// ProviderConnection READY directly, backed by the pre-seeded brain corpus. demo:seed (commit 3dcdeb7)
// loads the brain Connection + episodes but DELIBERATELY skips the ProviderConnection mirror, so every
// connector starts DISCONNECTED on the Connections page. The operator can then paste anything / run the
// real connect flow on camera and the tile flips green, visually identical to the live self-host
// experience. Cold-start sync is also skipped (the corpus is already seeded), so the brain answers the
// moment a connector flips READY. No flag => this module is INERT: every connect path enforces live
// validation and vaults exactly as today.
//
// SECURITY (CON-91): the bypass CANNOT trigger without the env flag. isDemoConnectMockEnabled() is the
// single gate (a strict === "1" string compare against process.env only). There is no request field,
// header, query, or body input that can flip it. When active it emits a loud one-time warning so an
// operator can never miss that live credential validation is disabled. credentialId is left null on the
// mock rows: no credential is ever vaulted in demo mode, so there is nothing sensitive at rest.

import {
  type ExternalProvider,
  type PrismaClient,
  type ProviderAccountKind,
} from "@connectai/database";
import {
  ensureBrainConnection,
  type EnsureBrainConnectionLogger,
} from "./ensure-brain-connection.js";

const DEMO_CONNECT_MOCK_ENV = "COBRAIN_DEMO_CONNECT_MOCK";
const SOURCE = "demo-connect-mock";

let warned = false;

/**
 * The single gate for demo-connect mode. True only when COBRAIN_DEMO_CONNECT_MOCK is exactly "1".
 * Reads the process environment only (never any request input). Emits a loud one-time warning the first
 * time it reports enabled, so an operator cannot miss that credential validation + the vault are bypassed.
 */
export function isDemoConnectMockEnabled(): boolean {
  const enabled = process.env[DEMO_CONNECT_MOCK_ENV] === "1";
  if (enabled && !warned) {
    warned = true;
    console.warn(
      `[SECURITY] ${DEMO_CONNECT_MOCK_ENV}=1 is set: connect paths SKIP live credential validation and ` +
        `the vault, marking connectors READY against the seeded demo corpus. This is the CON-89 ` +
        `demo-recording mode and must NEVER be enabled in production self-host.`,
    );
  }
  return enabled;
}

const noopDemoLogger: EnsureBrainConnectionLogger = { error() {} };

export type DemoMockAccount = { externalAccountId: string; displayName: string };

/**
 * Idempotently provision a READY ProviderConnection + one READY ProviderAccount per `accounts` entry for
 * `provider`, WITHOUT validating any credential or writing to the vault, then ensure the brain Connection
 * is READY so the workspace looks fully connected on the Connections page and MCP list_sources. Mirrors
 * the live provisioning DB shape (os-0 findFirst + update/create split, workspace-scoped writes) but
 * leaves credentialId null because no credential is vaulted in demo mode.
 *
 * MUST be called from inside the env-gated demo branch of a connect service (behind
 * isDemoConnectMockEnabled()) and from within runWithWorkspace so the tenant backstop sees the tenant.
 * Returns brainConnectionId null when the provider's ConnectorType catalog row is absent (caller maps
 * that to a CONNECTOR_TYPE_MISSING error, exactly as the live path does).
 */
export async function provisionDemoProviderConnection(
  prisma: PrismaClient,
  args: {
    workspaceId: string;
    provider: ExternalProvider;
    accountKind: ProviderAccountKind;
    accountLabel: string;
    accountUrl: string;
    accounts: DemoMockAccount[];
    logger?: EnsureBrainConnectionLogger;
  },
): Promise<{ providerConnectionId: string; brainConnectionId: string | null }> {
  const { workspaceId, provider, accountKind, accountLabel, accountUrl, accounts } = args;
  const metadata = { source: SOURCE, demoMock: true };

  const connection = await prisma.providerConnection.upsert({
    where: { workspaceId_provider: { workspaceId, provider } },
    create: {
      workspaceId,
      provider,
      status: "READY",
      accountLabel,
      accountUrl,
      metadata,
    },
    update: {
      status: "READY",
      accountLabel,
      accountUrl,
      metadata,
    },
    select: { id: true },
  });

  for (const account of accounts) {
    const existing = await prisma.providerAccount.findFirst({
      where: {
        workspaceId,
        connectionId: connection.id,
        kind: accountKind,
        externalAccountId: account.externalAccountId,
      },
      select: { id: true },
    });
    if (existing) {
      await prisma.providerAccount.update({
        where: { id_workspaceId: { id: existing.id, workspaceId } },
        data: {
          status: "READY",
          displayName: account.displayName,
          accountUrl,
          metadata,
          lastError: null,
        },
      });
    } else {
      await prisma.providerAccount.create({
        data: {
          workspaceId,
          connectionId: connection.id,
          provider,
          kind: accountKind,
          status: "READY",
          externalAccountId: account.externalAccountId,
          displayName: account.displayName,
          accountUrl,
          metadata,
          lastError: null,
        },
      });
    }
  }

  const brainConnectionId = await ensureBrainConnection(prisma, {
    workspaceId,
    provider,
    logger: args.logger ?? noopDemoLogger,
  });

  return { providerConnectionId: connection.id, brainConnectionId };
}
