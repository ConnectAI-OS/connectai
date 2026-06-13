// GitHub App installation onboarding service. The request carries only a
// numeric installation id. The platform GitHub App private key stays in the
// vault under github_app or GITHUB_APP_SECRET_NAME, and the workspace credential
// stores only the installation id plus read-only permission labels.
//
// PRIVACY (database.md section 5): no provider body, title, comment, name,
// email, token, private key, review text, diff, or commit message is persisted.
// The vault payload is derived operational metadata only:
// `{ provider, installationId, scopes }`.
//
// TENANCY: workspaceId is session-bound by the API auth hook and every write is
// executed under runWithWorkspace.

import { ok, err, type AppResult } from "@connectai/result";
import {
  CredentialType,
  ExternalProvider,
  ProviderAccountKind,
  runWithWorkspace,
  type PrismaClient,
} from "@connectai/database";
import { saveCredential } from "@connectai/vault";
import {
  GITHUB_REQUIRED_PERMISSIONS,
  validateGitHubInstallation,
} from "@connectai/connections";
import {
  isDemoConnectMockEnabled,
  provisionDemoProviderConnection,
} from "./demo-connect-mock.js";

const GITHUB_CONNECTOR_KEY = "github";
// Stable externalAccountId for the demo mock account (no real installation id is validated in demo mode).
const DEMO_EXTERNAL_ACCOUNT_ID = "github";
const ACCOUNT_URL = "https://github.com/settings/installations";
const SOURCE = "connect-github-route";

export type ConnectGitHubResult = {
  provider: "GITHUB";
  status: "READY";
  providerConnectionId: string;
  brainConnectionId: string;
};

function normalizeInstallationId(input: string): AppResult<string> {
  const trimmed = input.trim();
  if (!/^\d+$/.test(trimmed)) {
    return err({
      code: "GITHUB_INSTALLATION_ID_INVALID",
      message: "A numeric GitHub App installation id is required.",
      statusHint: 400,
    });
  }
  return ok(trimmed);
}

export async function connectGitHubInstallation(
  prisma: PrismaClient,
  args: {
    workspaceId: string;
    installationId: string;
    fetcher?: typeof fetch;
    validate?: (installationId: string) => Promise<AppResult<true>>;
    saveCredentialFn?: typeof saveCredential;
  },
): Promise<AppResult<ConnectGitHubResult>> {
  // DEMO-CONNECT MODE (CON-91, env-gated by COBRAIN_DEMO_CONNECT_MOCK=1, NEVER in prod): skip the live
  // installation validation + the vault and mark GitHub READY against the seeded corpus. The operator can
  // paste any installation id on camera and the tile flips green. Inert when the flag is unset.
  if (isDemoConnectMockEnabled()) {
    const { workspaceId } = args;
    return runWithWorkspace(workspaceId, async (): Promise<AppResult<ConnectGitHubResult>> => {
      const provisioned = await provisionDemoProviderConnection(prisma, {
        workspaceId,
        provider: ExternalProvider.GITHUB,
        accountKind: ProviderAccountKind.GITHUB_INSTALLATION,
        accountLabel: "GitHub",
        accountUrl: ACCOUNT_URL,
        accounts: [{ externalAccountId: DEMO_EXTERNAL_ACCOUNT_ID, displayName: "GitHub" }],
      });
      if (!provisioned.brainConnectionId) {
        return err({
          code: "GITHUB_CONNECTOR_TYPE_MISSING",
          message: "The GitHub connector type is not seeded.",
          statusHint: 500,
        });
      }
      return ok({
        provider: "GITHUB",
        status: "READY",
        providerConnectionId: provisioned.providerConnectionId,
        brainConnectionId: provisioned.brainConnectionId,
      });
    });
  }

  const normalized = normalizeInstallationId(args.installationId);
  if (!normalized.ok) return normalized;

  const installationId = normalized.data;
  const validate =
    args.validate ??
    ((id: string): Promise<AppResult<true>> =>
      validateGitHubInstallation({
        installationId: id,
        ...(args.fetcher ? { fetcher: args.fetcher } : {}),
      }));
  const ping = await validate(installationId);
  if (!ping.ok) {
    return err({
      code: ping.error.code,
      message: "The GitHub App installation could not be validated.",
      statusHint: ping.error.statusHint ?? 400,
    });
  }

  const { workspaceId } = args;
  const displayName = "GitHub";
  const storeCredential = args.saveCredentialFn ?? saveCredential;

  return runWithWorkspace(workspaceId, async (): Promise<AppResult<ConnectGitHubResult>> => {
    const credential = await storeCredential(
      workspaceId,
      `${GITHUB_CONNECTOR_KEY}:installation`,
      CredentialType.GITHUB_APP,
      {
        provider: GITHUB_CONNECTOR_KEY,
        installationId,
        scopes: [...GITHUB_REQUIRED_PERMISSIONS],
      },
    );

    const connection = await prisma.providerConnection.upsert({
      where: { workspaceId_provider: { workspaceId, provider: ExternalProvider.GITHUB } },
      create: {
        workspaceId,
        provider: ExternalProvider.GITHUB,
        status: "READY",
        accountLabel: displayName,
        accountUrl: ACCOUNT_URL,
        credentialId: credential.id,
        metadata: { source: SOURCE },
      },
      update: {
        status: "READY",
        accountLabel: displayName,
        accountUrl: ACCOUNT_URL,
        credentialId: credential.id,
        metadata: { source: SOURCE },
      },
      select: { id: true },
    });

    const existing = await prisma.providerAccount.findFirst({
      where: {
        workspaceId,
        connectionId: connection.id,
        kind: ProviderAccountKind.GITHUB_INSTALLATION,
        externalAccountId: installationId,
      },
      select: { id: true },
    });
    await prisma.providerAccount.updateMany({
      where: {
        workspaceId,
        connectionId: connection.id,
        provider: ExternalProvider.GITHUB,
        kind: ProviderAccountKind.GITHUB_INSTALLATION,
        externalAccountId: { not: installationId },
      },
      data: {
        credentialId: null,
        status: "NOT_CONNECTED",
        lastError: null,
      },
    });
    if (existing) {
      await prisma.providerAccount.update({
        where: { id_workspaceId: { id: existing.id, workspaceId } },
        data: {
          credentialId: credential.id,
          status: "READY",
          displayName,
          accountUrl: ACCOUNT_URL,
          metadata: { source: SOURCE },
          lastError: null,
        },
      });
    } else {
      await prisma.providerAccount.create({
        data: {
          workspaceId,
          connectionId: connection.id,
          credentialId: credential.id,
          provider: ExternalProvider.GITHUB,
          kind: ProviderAccountKind.GITHUB_INSTALLATION,
          status: "READY",
          externalAccountId: installationId,
          displayName,
          accountUrl: ACCOUNT_URL,
          metadata: { source: SOURCE },
          lastError: null,
        },
      });
    }

    const connectorType = await prisma.connectorType.findUnique({
      where: { key: GITHUB_CONNECTOR_KEY },
      select: { id: true },
    });
    if (!connectorType) {
      return err({
        code: "GITHUB_CONNECTOR_TYPE_MISSING",
        message: "The GitHub connector type is not seeded.",
        statusHint: 500,
      });
    }

    const existingConn = await prisma.connection.findFirst({
      where: { workspaceId, connectorTypeId: connectorType.id },
      select: { id: true },
    });
    let brainConnectionId: string;
    if (existingConn) {
      await prisma.connection.updateMany({
        where: { id: existingConn.id, workspaceId },
        data: { status: "READY" },
      });
      brainConnectionId = existingConn.id;
    } else {
      const created = await prisma.connection.create({
        data: { workspaceId, connectorTypeId: connectorType.id, status: "READY", config: {} },
        select: { id: true },
      });
      brainConnectionId = created.id;
    }

    return ok({
      provider: "GITHUB",
      status: "READY",
      providerConnectionId: connection.id,
      brainConnectionId,
    });
  });
}
