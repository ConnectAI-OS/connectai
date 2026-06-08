// Live Linear connector factory: resolves a READY LINEAR ProviderAccount, reads its OAuth credential
// from the vault by `cred_<id>`, refreshes the short-lived access token when needed, wires the GraphQL
// transport, and registers the connector under 'linear'. Personal API keys are accepted only for
// internal smoke when a vaulted payload explicitly marks authMode: "api_key"; OAuth is the production
// path.
//
// PRIVACY (database rules section 5): tokens are read from and written to the vault only, never from
// the DB, and never logged. The DB row holds only the vault credential reference + non-sensitive
// metadata (granted scopes, organization id/urlKey).

import { z } from "zod";
import { err, ok, type AppResult } from "@connectai/result";
import { prisma } from "@connectai/database";
import { readSecret, writeSecret } from "@connectai/vault";
import { ConnectorRegistry, type Connector } from "@connectai/connectors-core";
import { getOAuthConfig, getOAuthEnv } from "../../oauth/platforms.js";
import { LinearConnector, type LinearSynthesize } from "../linear-connector.js";
import { createLinearTransport, type LinearTransportOptions } from "./transport.js";
import { normalizeGrantedScopes } from "../connector-helpers.js";

const LINEAR_REQUIRED_READ_SCOPES = ["read"];
const REFRESH_SKEW_MS = 60_000;

const LinearCredentialSecretSchema = z
  .object({
    provider: z.literal("linear").optional(),
    accessToken: z.string().min(1).optional(),
    refreshToken: z.string().min(1).optional(),
    expiresAt: z.string().optional(),
    scopes: z.union([z.string(), z.array(z.string())]).optional(),
    organizationId: z.string().optional(),
    organizationUrlKey: z.string().optional(),
    authMode: z.enum(["oauth", "api_key"]).optional(),
    apiKey: z.string().min(1).optional(),
  })
  .passthrough()
  .refine((value) => Boolean(value.apiKey ?? value.accessToken), {
    message: "Linear credential must carry an accessToken or apiKey",
  });

const LinearRefreshTokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.number().int().positive().optional(),
    scope: z.union([z.string(), z.array(z.string())]).optional(),
    token_type: z.string().optional(),
  })
  .passthrough();

const LinearConnectionConfigSchema = z
  .object({
    linear: z
      .object({
        authMode: z.enum(["oauth", "api_key"]).optional(),
        pageSize: z.number().int().positive().optional(),
      })
      .passthrough()
      .optional(),
    authMode: z.enum(["oauth", "api_key"]).optional(),
    pageSize: z.number().int().positive().optional(),
  })
  .passthrough();

export type BuildLinearConnectorResult = {
  registry: ConnectorRegistry;
  linear: Connector;
};

function factoryError(code: string, message: string, statusHint = 400): AppResult<never> {
  return err({ code, message, statusHint });
}

function isExpired(expiresAt: string | undefined): boolean {
  if (!expiresAt) return false;
  const time = new Date(expiresAt).getTime();
  return Number.isFinite(time) && time <= Date.now() + REFRESH_SKEW_MS;
}

function parseScopes(scope: string | string[] | undefined, fallback: string[]): string[] {
  if (Array.isArray(scope)) return scope.map((s) => s.trim()).filter(Boolean);
  if (typeof scope === "string" && scope.length > 0) {
    return scope.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
  }
  return [...fallback];
}

async function refreshLinearAccessToken(args: {
  refreshToken: string;
  fetcher: typeof fetch;
}): Promise<AppResult<{ accessToken: string; refreshToken: string; expiresAt: string; scopes: string[] }>> {
  const config = getOAuthConfig("linear");
  if (!config) {
    return factoryError("CONFIG_MISSING", "OAuth provider config missing for linear", 500);
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return factoryError("CONFIG_MISSING", "LINEAR_CLIENT_ID / LINEAR_CLIENT_SECRET not configured", 500);
  }

  let response: Response;
  try {
    response = await args.fetcher(env.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: args.refreshToken,
        client_id: env.clientId,
        client_secret: env.clientSecret,
      }),
    });
  } catch (cause) {
    return factoryError(
      "LINEAR_TOKEN_REFRESH_FAILED",
      cause instanceof Error ? cause.message : "Linear token refresh failed",
      502,
    );
  }
  if (!response.ok) {
    return factoryError(
      "LINEAR_TOKEN_REFRESH_FAILED",
      `Linear token endpoint returned ${response.status}.`,
      502,
    );
  }

  let parsed: z.infer<typeof LinearRefreshTokenResponseSchema>;
  try {
    parsed = LinearRefreshTokenResponseSchema.parse(await response.json());
  } catch (cause) {
    return factoryError(
      "LINEAR_TOKEN_REFRESH_RESPONSE_MALFORMED",
      cause instanceof Error ? cause.message : "malformed Linear refresh response",
      502,
    );
  }

  return ok({
    accessToken: parsed.access_token,
    refreshToken: parsed.refresh_token ?? args.refreshToken,
    expiresAt: new Date(Date.now() + (parsed.expires_in ?? 86_399) * 1_000).toISOString(),
    scopes: parseScopes(parsed.scope, LINEAR_REQUIRED_READ_SCOPES),
  });
}

export async function buildLinearConnector(args: {
  workspaceId: string;
  providerAccountId: string;
  registry?: ConnectorRegistry;
  fetcher?: typeof fetch;
  synthesize?: LinearSynthesize;
}): Promise<AppResult<BuildLinearConnectorResult>> {
  const account = await prisma.providerAccount.findFirst({
    where: {
      id: args.providerAccountId,
      workspaceId: args.workspaceId,
      provider: "LINEAR",
    },
    select: {
      id: true,
      status: true,
      credentialId: true,
      connection: { select: { credentialId: true, metadata: true } },
    },
  });
  if (!account) {
    return factoryError("PROVIDER_ACCOUNT_NOT_FOUND", "Linear account was not found.", 404);
  }
  if (account.status !== "READY") {
    return factoryError("PROVIDER_ACCOUNT_NOT_READY", "Linear account needs to be reconnected.", 412);
  }
  const credentialId = account.credentialId ?? account.connection.credentialId;
  if (!credentialId) {
    return factoryError("PROVIDER_CREDENTIAL_MISSING", "Linear account has no credential.", 412);
  }

  let secret: z.infer<typeof LinearCredentialSecretSchema>;
  try {
    secret = LinearCredentialSecretSchema.parse(
      JSON.parse(await readSecret(`cred_${credentialId}`)),
    );
  } catch (cause) {
    return factoryError(
      "PROVIDER_CREDENTIAL_UNREADABLE",
      cause instanceof Error ? cause.message : "Could not read Linear credential.",
      500,
    );
  }

  const fetcher = args.fetcher ?? fetch;
  const parsedConfig = LinearConnectionConfigSchema.safeParse(account.connection.metadata ?? {});
  const authMode =
    (parsedConfig.success
      ? parsedConfig.data.linear?.authMode ?? parsedConfig.data.authMode
      : undefined) ??
    secret.authMode ??
    (secret.apiKey ? "api_key" : "oauth");

  let token: string;
  let scopes = normalizeGrantedScopes(secret.scopes, authMode === "api_key" ? ["api_key"] : LINEAR_REQUIRED_READ_SCOPES);
  if (authMode === "api_key") {
    token = secret.apiKey ?? secret.accessToken!;
  } else {
    if (!secret.accessToken || !secret.refreshToken) {
      return factoryError("PROVIDER_CREDENTIAL_UNREADABLE", "Linear OAuth credential is missing accessToken or refreshToken.", 500);
    }
    if (isExpired(secret.expiresAt)) {
      const refreshed = await refreshLinearAccessToken({
        refreshToken: secret.refreshToken,
        fetcher,
      });
      if (!refreshed.ok) return refreshed;
      token = refreshed.data.accessToken;
      scopes = refreshed.data.scopes;
      await writeSecret(
        `cred_${credentialId}`,
        JSON.stringify({
          ...secret,
          provider: "linear",
          accessToken: refreshed.data.accessToken,
          refreshToken: refreshed.data.refreshToken,
          expiresAt: refreshed.data.expiresAt,
          scopes: refreshed.data.scopes,
        }),
      );
    } else {
      token = secret.accessToken;
    }
  }

  const transportOptions: LinearTransportOptions = { authMode };
  if (parsedConfig.success) {
    const pageSize = parsedConfig.data.linear?.pageSize ?? parsedConfig.data.pageSize;
    if (pageSize) transportOptions.pageSize = pageSize;
  }

  const client = createLinearTransport({
    accessToken: token,
    fetcher,
    options: transportOptions,
  });
  const linear = new LinearConnector({
    client,
    scopes,
    ...(args.synthesize ? { synthesize: args.synthesize } : {}),
  });

  const registry = args.registry ?? new ConnectorRegistry();
  registry.register("linear", linear);

  return ok({ registry, linear });
}
