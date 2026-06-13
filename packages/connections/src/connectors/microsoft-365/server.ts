// Live Microsoft 365 connector factory. Resolves a READY MICROSOFT_365 ProviderAccount, reads the
// credential from the vault by cred_<id>, wires a Microsoft Graph transport, and registers the connector
// under "microsoft-365".
//
// Two credential modes are supported (CON-32):
//   - Delegated OAuth (legacy): a per-user refresh token. Microsoft rotates it on every refresh, so a
//     returned replacement is written back to the vault (mirrors the Zoom/Atlassian rotation path). Graph
//     reads target `/me`.
//   - Sovereign app-only (Option E): the customer's OWN Entra tenant app (tenant id + client id +
//     secret), admin-consented. No ConnectAI-owned app, no per-user OAuth. A client-credentials token
//     reads tenant-wide; the user this ProviderAccount represents (externalAccountId) is named at the
//     Graph path layer (`/users/{id}`), so one tenant app drives a per-user account per mailbox.

import { z } from "zod";
import { err, ok, type AppResult } from "@connectai/result";
import { prisma } from "@connectai/database";
import { readSecret, writeSecret } from "@connectai/vault";
import { ConnectorRegistry, type Connector } from "@connectai/connectors-core";
import { refreshMicrosoftAccessToken } from "../../oauth/refresh.js";
import {
  SovereignMicrosoftCredentialSchema,
  mintMicrosoftAppOnlyToken,
} from "../../oauth/sovereign.js";
import type { Microsoft365AccessTokenProvider } from "./transport.js";
import {
  Microsoft365Connector,
  type Microsoft365Synthesize,
  MICROSOFT_365_CONNECTOR_SCOPES,
} from "../microsoft-365-connector.js";
import { createMicrosoft365Transport } from "./transport.js";
import { normalizeGrantedScopes } from "../connector-helpers.js";

const Microsoft365OAuthCredentialSecretSchema = z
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
      externalAccountId: true,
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

  let raw: unknown;
  try {
    raw = JSON.parse(await readSecret(`cred_${credentialId}`));
  } catch (cause) {
    return err({
      code: "PROVIDER_CREDENTIAL_UNREADABLE",
      message:
        cause instanceof Error ? cause.message : "Could not read Microsoft 365 credential.",
      statusHint: 500,
    });
  }

  // Branch on credential mode. Both arms produce a token provider + the Graph user target + granted
  // scopes; the connector mechanics downstream are identical. Discriminate by safeParse (the OAuth arm
  // is a passthrough object, so `in`-narrowing would not work).
  let getAccessToken: Microsoft365AccessTokenProvider;
  let userId: string | undefined;
  let grantedScopes: string[];

  const sovereign = SovereignMicrosoftCredentialSchema.safeParse(raw);
  if (sovereign.success) {
    // Sovereign app-only: the user to read is this account's externalAccountId (an id or UPN).
    const target = account.externalAccountId;
    if (!target) {
      return err({
        code: "PROVIDER_SUBJECT_MISSING",
        message: "Sovereign Microsoft 365 account has no user to read.",
        statusHint: 412,
      });
    }
    const cred = sovereign.data;
    userId = target;
    grantedScopes = [...MICROSOFT_365_CONNECTOR_SCOPES];
    getAccessToken = async () => {
      const minted = await mintMicrosoftAppOnlyToken({
        tenantId: cred.tenantId,
        clientId: cred.clientId,
        clientSecret: cred.clientSecret,
        ...(args.fetcher ? { fetcher: args.fetcher } : {}),
      });
      if (!minted.ok) return minted;
      return ok(minted.data.accessToken);
    };
  } else {
    const parsed = Microsoft365OAuthCredentialSecretSchema.safeParse(raw);
    if (!parsed.success) {
      return err({
        code: "PROVIDER_CREDENTIAL_UNREADABLE",
        message:
          "Credential did not match the OAuth or sovereign Microsoft 365 shape.",
        statusHint: 500,
      });
    }
    // Delegated OAuth: refresh + rotate-on-refresh against `/me`. `secret` is mutable so the rotated
    // refresh token is reused within this factory instance after it is persisted.
    let secret = parsed.data;
    grantedScopes = normalizeGrantedScopes(secret.scopes, [
      ...MICROSOFT_365_CONNECTOR_SCOPES,
    ]);
    getAccessToken = async () => {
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
    };
  }

  const client = createMicrosoft365Transport({
    getAccessToken,
    ...(userId ? { userId } : {}),
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  });

  const microsoft365 = new Microsoft365Connector({
    client,
    scopes: grantedScopes,
    ...(args.synthesize ? { synthesize: args.synthesize } : {}),
  });

  const registry = args.registry ?? new ConnectorRegistry();
  registry.register("microsoft-365", microsoft365);

  return ok({ registry, microsoft365 });
}
