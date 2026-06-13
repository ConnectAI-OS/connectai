// Live Zoom connector factory. Resolves a READY ZOOM ProviderAccount, reads the refresh token from
// the vault by cred_<id>, wires a token-refreshing Zoom transport, and registers the connector under
// "zoom". Provider OAuth app registration and Zoom Marketplace review are human provisioning work.

import { z } from "zod";
import { err, ok, type AppResult } from "@connectai/result";
import { prisma } from "@connectai/database";
import { readSecret, writeSecret } from "@connectai/vault";
import { ConnectorRegistry, type Connector } from "@connectai/connectors-core";
import { refreshZoomAccessToken, mintZoomS2SAccessToken } from "../../oauth/refresh.js";
import {
  ZoomConnector,
  type ZoomSynthesize,
  ZOOM_REQUIRED_SCOPES,
} from "../zoom-connector.js";
import { createZoomTransport } from "./transport.js";
import { normalizeGrantedScopes } from "../connector-helpers.js";

// Two credential shapes (CON-42). The user-OAuth path vaults { refreshToken } and exchanges it for a
// short-lived access token. A BYO server-to-server (S2S) app vaults { authMode: "s2s", accountId,
// clientId, clientSecret } and mints an access token on demand via the account_credentials grant (no
// refresh token: the token provider re-mints a fresh token each sync tick).
const ZoomCredentialSecretSchema = z
  .object({
    provider: z.literal("zoom").optional(),
    authMode: z.enum(["oauth", "s2s"]).optional(),
    refreshToken: z.string().optional(),
    accountId: z.string().optional(),
    clientId: z.string().optional(),
    clientSecret: z.string().optional(),
    userId: z.string().min(1).optional(),
    scopes: z.union([z.string(), z.array(z.string())]).optional(),
  })
  .passthrough();

function isS2SZoom(secret: z.infer<typeof ZoomCredentialSecretSchema>): boolean {
  return (
    secret.authMode === "s2s" ||
    (!secret.refreshToken && !!secret.accountId && !!secret.clientId && !!secret.clientSecret)
  );
}

export type BuildZoomConnectorResult = {
  registry: ConnectorRegistry;
  zoom: Connector;
};

export async function buildZoomConnector(args: {
  workspaceId: string;
  providerAccountId: string;
  registry?: ConnectorRegistry;
  fetcher?: typeof fetch;
  synthesize?: ZoomSynthesize;
}): Promise<AppResult<BuildZoomConnectorResult>> {
  const account = await prisma.providerAccount.findFirst({
    where: {
      id: args.providerAccountId,
      workspaceId: args.workspaceId,
      provider: "ZOOM",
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
      message: "Zoom account was not found.",
      statusHint: 404,
    });
  }
  if (account.status !== "READY") {
    return err({
      code: "PROVIDER_ACCOUNT_NOT_READY",
      message: "Zoom account needs to be reconnected.",
      statusHint: 412,
    });
  }
  const credentialId = account.credentialId ?? account.connection.credentialId;
  if (!credentialId) {
    return err({
      code: "PROVIDER_CREDENTIAL_MISSING",
      message: "Zoom account has no credential.",
      statusHint: 412,
    });
  }

  let secret: z.infer<typeof ZoomCredentialSecretSchema>;
  try {
    secret = ZoomCredentialSecretSchema.parse(
      JSON.parse(await readSecret(`cred_${credentialId}`)),
    );
  } catch (cause) {
    return err({
      code: "PROVIDER_CREDENTIAL_UNREADABLE",
      message: cause instanceof Error ? cause.message : "Could not read Zoom credential.",
      statusHint: 500,
    });
  }

  const s2s = isS2SZoom(secret);
  if (s2s && (!secret.accountId || !secret.clientId || !secret.clientSecret)) {
    return err({
      code: "PROVIDER_CREDENTIAL_UNREADABLE",
      message: "Zoom S2S credential is missing accountId, clientId, or clientSecret.",
      statusHint: 500,
    });
  }
  if (!s2s && !secret.refreshToken) {
    return err({
      code: "PROVIDER_CREDENTIAL_UNREADABLE",
      message: "Zoom OAuth credential is missing a refreshToken.",
      statusHint: 500,
    });
  }

  const client = createZoomTransport({
    getAccessToken: async () => {
      // S2S: mint a fresh access token from the account_credentials grant on every tick (no refresh
      // token to rotate or persist). OAuth: exchange and write back a rotated refresh token.
      if (s2s) {
        const minted = await mintZoomS2SAccessToken({
          accountId: secret.accountId as string,
          clientId: secret.clientId as string,
          clientSecret: secret.clientSecret as string,
          ...(args.fetcher ? { fetcher: args.fetcher } : {}),
        });
        if (!minted.ok) return minted;
        return ok(minted.data.accessToken);
      }
      const refreshed = await refreshZoomAccessToken({
        refreshToken: secret.refreshToken as string,
        ...(args.fetcher ? { fetcher: args.fetcher } : {}),
      });
      if (!refreshed.ok) return refreshed;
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
  const zoom = new ZoomConnector({
    client,
    scopes: normalizeGrantedScopes(secret.scopes, [...ZOOM_REQUIRED_SCOPES]),
    ...(args.synthesize ? { synthesize: args.synthesize } : {}),
  });

  const registry = args.registry ?? new ConnectorRegistry();
  registry.register("zoom", zoom);

  return ok({ registry, zoom });
}
