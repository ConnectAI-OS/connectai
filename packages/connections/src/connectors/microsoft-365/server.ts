// Live Microsoft 365 connector factory. Resolves a READY MICROSOFT_365 ProviderAccount, reads the OAuth
// refresh token from the vault by cred_<id>, wires a token-refreshing Microsoft Graph transport, and
// registers the connector under "microsoft-365". Microsoft rotates the refresh token on every refresh,
// so a returned replacement is written back to the vault (mirrors the Zoom/Atlassian rotation path).
// Provider OAuth app registration and any tenant admin consent are human provisioning work.

import { z } from "zod";
import { err, ok, type AppResult } from "@connectai/result";
import { prisma } from "@connectai/database";
import { readSecret, writeSecret } from "@connectai/vault";
import { ConnectorRegistry, type Connector } from "@connectai/connectors-core";
import { refreshMicrosoftAccessToken } from "../../oauth/refresh.js";
import {
  Microsoft365Connector,
  type Microsoft365Synthesize,
  MICROSOFT_365_CONNECTOR_SCOPES,
} from "../microsoft-365-connector.js";
import { createMicrosoft365Transport } from "./transport.js";
import { normalizeGrantedScopes } from "../connector-helpers.js";

const Microsoft365CredentialSecretSchema = z
  .object({
    provider: z.literal("microsoft-365").optional(),
    refreshToken: z.string().min(1),
    userId: z.string().min(1).optional(),
    scopes: z.union([z.string(), z.array(z.string())]).optional(),
  })
  .passthrough();

export type BuildMicrosoft365ConnectorResult = {
  registry: ConnectorRegistry;
  microsoft365: Connector;
};

export async function buildMicrosoft365Connector(args: {
  workspaceId: string;
  providerAccountId: string;
  registry?: ConnectorRegistry;
  fetcher?: typeof fetch;
  synthesize?: Microsoft365Synthesize;
}): Promise<AppResult<BuildMicrosoft365ConnectorResult>> {
  const account = await prisma.providerAccount.findFirst({
    where: {
      id: args.providerAccountId,
      workspaceId: args.workspaceId,
      provider: "MICROSOFT_365",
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
      message: "Microsoft 365 account was not found.",
      statusHint: 404,
    });
  }
  if (account.status !== "READY") {
    return err({
      code: "PROVIDER_ACCOUNT_NOT_READY",
      message: "Microsoft 365 account needs to be reconnected.",
      statusHint: 412,
    });
  }
  const credentialId = account.credentialId ?? account.connection.credentialId;
  if (!credentialId) {
    return err({
      code: "PROVIDER_CREDENTIAL_MISSING",
      message: "Microsoft 365 account has no credential.",
      statusHint: 412,
    });
  }

  let secret: z.infer<typeof Microsoft365CredentialSecretSchema>;
  try {
    secret = Microsoft365CredentialSecretSchema.parse(
      JSON.parse(await readSecret(`cred_${credentialId}`)),
    );
  } catch (cause) {
    return err({
      code: "PROVIDER_CREDENTIAL_UNREADABLE",
      message:
        cause instanceof Error ? cause.message : "Could not read Microsoft 365 credential.",
      statusHint: 500,
    });
  }

  const client = createMicrosoft365Transport({
    getAccessToken: async () => {
      const refreshed = await refreshMicrosoftAccessToken({
        refreshToken: secret.refreshToken,
        ...(args.fetcher ? { fetcher: args.fetcher } : {}),
      });
      if (!refreshed.ok) return refreshed;
      // Microsoft rotates the refresh token: persist the replacement so the next refresh succeeds.
      if (
        refreshed.data.refreshToken &&
        refreshed.data.refreshToken !== secret.refreshToken
      ) {
        secret = { ...secret, refreshToken: refreshed.data.refreshToken };
        await writeSecret(`cred_${credentialId}`, JSON.stringify(secret));
      }
      return ok(refreshed.data.accessToken);
    },
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  });

  const microsoft365 = new Microsoft365Connector({
    client,
    scopes: normalizeGrantedScopes(secret.scopes, [...MICROSOFT_365_CONNECTOR_SCOPES]),
    ...(args.synthesize ? { synthesize: args.synthesize } : {}),
  });

  const registry = args.registry ?? new ConnectorRegistry();
  registry.register("microsoft-365", microsoft365);

  return ok({ registry, microsoft365 });
}
