// Live HubSpot connector factory. Resolves a READY HUBSPOT ProviderAccount, reads the OAuth
// refresh token from the vault, refreshes an access token, wires the HubSpot API transport, and
// registers the connector under "hubspot".
//
// PRIVACY: the refresh token and access token are read from the vault only, never from the DB, and
// never logged. The DB row holds only the credential reference and non-sensitive provider metadata.

import { z } from "zod";
import { err, ok, type AppResult } from "@connectai/result";
import { prisma } from "@connectai/database";
import { readSecret, writeSecret } from "@connectai/vault";
import { ConnectorRegistry, type Connector } from "@connectai/connectors-core";
import { refreshHubSpotAccessToken } from "../../oauth/refresh.js";
import {
  HubSpotConnector,
  HUBSPOT_CRM_READ_SCOPES,
  type HubSpotSynthesize,
} from "../hubspot-connector.js";
import { createHubSpotTransport } from "./transport.js";
import { normalizeGrantedScopes } from "../connector-helpers.js";

// Two credential shapes (CON-42). The OAuth public-app path vaults { refreshToken } and refreshes a
// short-lived access token. A BYO private-app token is itself a durable access token used directly as a
// Bearer (no refresh, no token endpoint), mirroring Calendly's PAT carve-out: when `accessToken` is
// present and there is no `refreshToken`, the connector uses it verbatim.
const HubSpotCredentialSecretSchema = z
  .object({
    provider: z.literal("hubspot").optional(),
    accessToken: z.string().optional(),
    refreshToken: z.string().optional(),
    hubId: z.union([z.string(), z.number()]).optional(),
    scopes: z.union([z.string(), z.array(z.string())]).optional(),
  })
  .passthrough();

export type BuildHubSpotConnectorResult = {
  registry: ConnectorRegistry;
  hubspot: Connector;
};

export async function buildHubSpotConnector(args: {
  workspaceId: string;
  providerAccountId: string;
  registry?: ConnectorRegistry;
  fetcher?: typeof fetch;
  synthesize?: HubSpotSynthesize;
}): Promise<AppResult<BuildHubSpotConnectorResult>> {
  const account = await prisma.providerAccount.findFirst({
    where: {
      id: args.providerAccountId,
      workspaceId: args.workspaceId,
      provider: "HUBSPOT",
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
      message: "HubSpot account was not found.",
      statusHint: 404,
    });
  }
  if (account.status !== "READY") {
    return err({
      code: "PROVIDER_ACCOUNT_NOT_READY",
      message: "HubSpot account needs to be reconnected.",
      statusHint: 412,
    });
  }
  const credentialId = account.credentialId ?? account.connection.credentialId;
  if (!credentialId) {
    return err({
      code: "PROVIDER_CREDENTIAL_MISSING",
      message: "HubSpot account has no credential.",
      statusHint: 412,
    });
  }

  let secret: z.infer<typeof HubSpotCredentialSecretSchema>;
  try {
    secret = HubSpotCredentialSecretSchema.parse(
      JSON.parse(await readSecret(`cred_${credentialId}`)),
    );
  } catch (cause) {
    return err({
      code: "PROVIDER_CREDENTIAL_UNREADABLE",
      message: cause instanceof Error ? cause.message : "Could not read HubSpot credential.",
      statusHint: 500,
    });
  }

  const grantedScopes = normalizeGrantedScopes(secret.scopes, HUBSPOT_CRM_READ_SCOPES);

  // Private-app (BYO) mode: a durable access token with no refresh token. Use it verbatim; the
  // refreshProbe is a no-op that re-presents the same token (a private-app token does not expire and
  // there is no token endpoint to call). OAuth mode keeps the refresh-on-build + refreshProbe behavior.
  const isPrivateApp = !secret.refreshToken && !!secret.accessToken;

  let accessToken: string;
  let hubId: string | undefined;
  let refreshProbe: () => Promise<AppResult<string>>;

  if (isPrivateApp) {
    accessToken = secret.accessToken as string;
    hubId = secret.hubId !== undefined ? String(secret.hubId) : undefined;
    refreshProbe = async () => ok(accessToken);
  } else {
    if (!secret.refreshToken) {
      return err({
        code: "PROVIDER_CREDENTIAL_UNREADABLE",
        message: "HubSpot credential is missing both accessToken and refreshToken.",
        statusHint: 500,
      });
    }
    const refreshToken = secret.refreshToken;
    const refresh = () =>
      refreshHubSpotAccessToken({
        refreshToken,
        ...(args.fetcher ? { fetcher: args.fetcher } : {}),
      });

    const refreshed = await refresh();
    if (!refreshed.ok) return refreshed;

    accessToken = refreshed.data.accessToken;
    hubId = secret.hubId !== undefined ? String(secret.hubId) : refreshed.data.hubId;
    if (refreshed.data.refreshToken && refreshed.data.refreshToken !== secret.refreshToken) {
      secret = { ...secret, refreshToken: refreshed.data.refreshToken, hubId, scopes: grantedScopes };
      await writeSecret(`cred_${credentialId}`, JSON.stringify(secret));
    }
    refreshProbe = async () => {
      const probe = await refresh();
      if (!probe.ok) return probe;
      return ok(probe.data.accessToken);
    };
  }

  const client = createHubSpotTransport({
    accessToken,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
    options: { ...(hubId ? { hubId } : {}) },
  });
  const hubspot = new HubSpotConnector({
    client,
    scopes: grantedScopes,
    refreshProbe,
    ...(args.synthesize ? { synthesize: args.synthesize } : {}),
  });

  const registry = args.registry ?? new ConnectorRegistry();
  registry.register("hubspot", hubspot);

  return ok({ registry, hubspot });
}
