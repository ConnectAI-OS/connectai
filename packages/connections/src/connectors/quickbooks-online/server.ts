import { z } from "zod";
import { err, ok, type AppResult } from "@connectai/result";
import { prisma } from "@connectai/database";
import { readSecret, writeSecret } from "@connectai/vault";
import { ConnectorRegistry, type Connector } from "@connectai/connectors-core";
import {
  QuickBooksOnlineConnector,
  QUICKBOOKS_ONLINE_ACCOUNTING_SCOPES,
} from "../quickbooks-online-connector.js";
import { createQuickBooksOnlineTransport } from "./transport.js";
import {
  refreshQuickBooksOnlineAccessToken,
  type QuickBooksOnlineAccessTokenRefresh,
} from "../../oauth/token-exchange.js";
import { normalizeGrantedScopes } from "../connector-helpers.js";

const QuickBooksOnlineCredentialSecretSchema = z
  .object({
    provider: z.literal("quickbooks-online").optional(),
    refreshToken: z.string().min(1),
    realmId: z.string().min(1),
    scopes: z.union([z.string(), z.array(z.string())]).optional(),
    xRefreshTokenExpiresAt: z.string().optional(),
  })
  .passthrough();

export type BuildQuickBooksOnlineConnectorResult = {
  registry: ConnectorRegistry;
  quickbooksOnline: Connector;
};

export async function buildQuickBooksOnlineConnector(args: {
  workspaceId: string;
  providerAccountId: string;
  registry?: ConnectorRegistry;
  fetcher?: typeof fetch;
}): Promise<AppResult<BuildQuickBooksOnlineConnectorResult>> {
  const account = await prisma.providerAccount.findFirst({
    where: {
      id: args.providerAccountId,
      workspaceId: args.workspaceId,
      provider: "QUICKBOOKS_ONLINE",
    },
    select: {
      id: true,
      status: true,
      credentialId: true,
      connection: { select: { credentialId: true } },
    },
  });
  if (!account) {
    return err({
      code: "PROVIDER_ACCOUNT_NOT_FOUND",
      message: "QuickBooks Online account was not found.",
      statusHint: 404,
    });
  }
  if (account.status !== "READY") {
    return err({
      code: "PROVIDER_ACCOUNT_NOT_READY",
      message: "QuickBooks Online account needs to be reconnected.",
      statusHint: 412,
    });
  }
  const credentialId = account.credentialId ?? account.connection.credentialId;
  if (!credentialId) {
    return err({
      code: "PROVIDER_CREDENTIAL_MISSING",
      message: "QuickBooks Online account has no credential.",
      statusHint: 412,
    });
  }

  const vaultKey = `cred_${credentialId}`;
  let secret: z.infer<typeof QuickBooksOnlineCredentialSecretSchema>;
  try {
    secret = QuickBooksOnlineCredentialSecretSchema.parse(
      JSON.parse(await readSecret(vaultKey)),
    );
  } catch (cause) {
    return err({
      code: "PROVIDER_CREDENTIAL_UNREADABLE",
      message:
        cause instanceof Error
          ? cause.message
          : "Could not read QuickBooks Online credential.",
      statusHint: 500,
    });
  }

  async function refreshAccess(): Promise<AppResult<QuickBooksOnlineAccessTokenRefresh>> {
    const refreshed = await refreshQuickBooksOnlineAccessToken({
      refreshToken: secret.refreshToken,
      ...(args.fetcher ? { fetcher: args.fetcher } : {}),
    });
    if (!refreshed.ok) return refreshed;
    if (refreshed.data.refreshToken && refreshed.data.refreshToken !== secret.refreshToken) {
      secret = {
        ...secret,
        refreshToken: refreshed.data.refreshToken,
        ...(refreshed.data.xRefreshTokenExpiresAt
          ? { xRefreshTokenExpiresAt: refreshed.data.xRefreshTokenExpiresAt }
          : {}),
      };
      await writeSecret(vaultKey, JSON.stringify(secret));
    }
    return refreshed;
  }

  const access = await refreshAccess();
  if (!access.ok) return access;

  const client = createQuickBooksOnlineTransport({
    accessToken: access.data.accessToken,
    realmId: secret.realmId,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  });
  const quickbooksOnline = new QuickBooksOnlineConnector({
    client,
    scopes: normalizeGrantedScopes(secret.scopes, QUICKBOOKS_ONLINE_ACCOUNTING_SCOPES),
  });

  const registry = args.registry ?? new ConnectorRegistry();
  registry.register("quickbooks-online", quickbooksOnline);

  return ok({ registry, quickbooksOnline });
}
