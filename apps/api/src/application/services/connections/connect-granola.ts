// Granola paste-key onboarding service. Granola has no OAuth: the user generates a grn_ key in the
// Granola desktop app (Settings, Connectors, API keys) and pastes it. This validates the key with a
// live ping, writes it to the vault, and creates the READY Credential / ProviderConnection /
// ProviderAccount + brain Connection so the generic sync loop (buildLiveSyncEffects ->
// buildGranolaConnector) ingests the workspace's Granola meetings. It MIRRORS the connect-granola
// dev script and the F4 callback's os-0 workspace-scoped account upsert.
//
// PRIVACY (database.md section 5): the key lives only in the vault under cred_<id>; the DB row holds
// metadata only, never the key, never in logs.
//
// TENANCY: every write runs inside runWithWorkspace so the $extends default-deny backstop sees the
// active tenant. A workspace can only ever create its own rows (workspaceId is the session-bound
// tenant, never client input, passed by the controller from req.workspaceId).

import { ok, err, type AppResult } from "@connectai/result";
import {
  runWithWorkspace,
  CredentialType,
  ExternalProvider,
  ProviderAccountKind,
  type PrismaClient,
} from "@connectai/database";
import { saveCredential } from "@connectai/vault";
import { createGranolaTransport } from "@connectai/connections";
import {
  isDemoConnectMockEnabled,
  provisionDemoProviderConnection,
} from "./demo-connect-mock.js";

const GRANOLA_CONNECTOR_KEY = "granola";
// One Granola account per workspace for MVP; a stable externalAccountId for the account unique key.
const EXTERNAL_ACCOUNT_ID = "granola";
const ACCOUNT_URL = "https://notes.granola.ai";
const SOURCE = "connect-granola-route";

export type ConnectGranolaResult = {
  provider: "GRANOLA";
  status: "READY";
  providerConnectionId: string;
  brainConnectionId: string;
};

export async function connectGranolaWithKey(
  prisma: PrismaClient,
  args: { workspaceId: string; apiKey: string; fetcher?: typeof fetch },
): Promise<AppResult<ConnectGranolaResult>> {
  // DEMO-CONNECT MODE (CON-91, env-gated by COBRAIN_DEMO_CONNECT_MOCK=1, NEVER in prod): skip the live
  // key validation + the vault and mark Granola READY against the seeded corpus. The operator can paste
  // any key on camera and the tile flips green. Inert when the flag is unset.
  if (isDemoConnectMockEnabled()) {
    const { workspaceId } = args;
    return runWithWorkspace(workspaceId, async (): Promise<AppResult<ConnectGranolaResult>> => {
      const provisioned = await provisionDemoProviderConnection(prisma, {
        workspaceId,
        provider: ExternalProvider.GRANOLA,
        accountKind: ProviderAccountKind.GRANOLA_NOTES,
        accountLabel: "Granola",
        accountUrl: ACCOUNT_URL,
        accounts: [{ externalAccountId: EXTERNAL_ACCOUNT_ID, displayName: "Granola" }],
      });
      if (!provisioned.brainConnectionId) {
        return err({
          code: "GRANOLA_CONNECTOR_TYPE_MISSING",
          message: "The Granola connector type is not seeded.",
          statusHint: 500,
        });
      }
      return ok({
        provider: "GRANOLA",
        status: "READY",
        providerConnectionId: provisioned.providerConnectionId,
        brainConnectionId: provisioned.brainConnectionId,
      });
    });
  }

  const apiKey = args.apiKey.trim();
  if (apiKey.length === 0) {
    return err({
      code: "GRANOLA_KEY_REQUIRED",
      message: "A Granola API key is required.",
      statusHint: 400,
    });
  }

  // Validate the key with a live ping: reject an invalid key rather than create a dead connection.
  const ping = await createGranolaTransport({
    apiKey,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  }).ping();
  if (!ping.ok) {
    return err({
      code: "GRANOLA_KEY_INVALID",
      message:
        "The Granola API key could not be validated. Generate a key in the Granola desktop app (Settings, Connectors, API keys) and try again.",
      statusHint: 400,
    });
  }

  const { workspaceId } = args;
  const displayName = "Granola";

  return runWithWorkspace(workspaceId, async (): Promise<AppResult<ConnectGranolaResult>> => {
    // saveCredential upserts the Credential metadata row + writes the key payload to the vault.
    const credential = await saveCredential(
      workspaceId,
      `${GRANOLA_CONNECTOR_KEY}:default`,
      CredentialType.API_KEY,
      { provider: GRANOLA_CONNECTOR_KEY, apiKey },
    );

    const connection = await prisma.providerConnection.upsert({
      where: { workspaceId_provider: { workspaceId, provider: ExternalProvider.GRANOLA } },
      create: {
        workspaceId,
        provider: ExternalProvider.GRANOLA,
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

    // ProviderAccount: workspace-scoped findFirst + update-by-id / create (os-0 split, no upsert on
    // the workspaceId-less connectionId_kind_externalAccountId key).
    const existing = await prisma.providerAccount.findFirst({
      where: {
        workspaceId,
        connectionId: connection.id,
        kind: ProviderAccountKind.GRANOLA_NOTES,
        externalAccountId: EXTERNAL_ACCOUNT_ID,
      },
      select: { id: true },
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
          provider: ExternalProvider.GRANOLA,
          kind: ProviderAccountKind.GRANOLA_NOTES,
          status: "READY",
          externalAccountId: EXTERNAL_ACCOUNT_ID,
          displayName,
          accountUrl: ACCOUNT_URL,
          metadata: { source: SOURCE },
          lastError: null,
        },
      });
    }

    // Ensure the brain Connection (connectorType 'granola', READY) so the generic sync tick picks it up.
    const connectorType = await prisma.connectorType.findUnique({
      where: { key: GRANOLA_CONNECTOR_KEY },
      select: { id: true },
    });
    if (!connectorType) {
      return err({
        code: "GRANOLA_CONNECTOR_TYPE_MISSING",
        message: "The Granola connector type is not seeded.",
        statusHint: 500,
      });
    }
    const existingConn = await prisma.connection.findFirst({
      where: { workspaceId, connectorTypeId: connectorType.id },
      select: { id: true },
    });
    let brainConnectionId: string;
    if (existingConn) {
      await prisma.connection.update({
        where: { id: existingConn.id },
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
      provider: "GRANOLA",
      status: "READY",
      providerConnectionId: connection.id,
      brainConnectionId,
    });
  });
}
