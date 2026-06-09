// Live GitHub connector factory. Resolves a READY GITHUB ProviderAccount and
// wires the REST transport. New OAuth App connections read a user access token
// from cred_<id>. Legacy GitHub App installation connections read an
// installation id from cred_<id> and mint installation tokens from the platform
// App secret.
//
// PRIVACY (database rules section 5): the workspace credential stores only the
// installation id and non-sensitive permission labels. The platform private key
// is read from the vault only, never from the DB, and is never logged.

import { z } from "zod";
import { err, ok, type AppResult } from "@connectai/result";
import { prisma } from "@connectai/database";
import { readSecret } from "@connectai/vault";
import { ConnectorRegistry, type Connector } from "@connectai/connectors-core";
import {
  GitHubConnector,
  GITHUB_REQUIRED_PERMISSIONS,
  type GitHubSynthesize,
} from "../github-connector.js";
import { createGitHubTransport, type GitHubTransportOptions } from "./transport.js";
import {
  createGitHubInstallationAccessToken,
  type GitHubAppCredentials,
} from "./app-auth.js";
import { normalizeGrantedScopes } from "../connector-helpers.js";

export function githubPlatformSecretName(): string {
  return process.env["GITHUB_APP_SECRET_NAME"] ?? "github_app";
}

const GitHubCredentialSecretSchema = z
  .union([
    z
      .object({
        provider: z.literal("github").optional(),
        accessToken: z.string().min(1),
        userId: z.union([z.string().min(1), z.number().int().positive()]).optional(),
        login: z.string().min(1).optional(),
        scopes: z.union([z.string(), z.array(z.string())]).optional(),
      })
      .passthrough(),
    z
      .object({
        provider: z.literal("github").optional(),
        installationId: z.union([z.string().min(1), z.number().int().positive()]),
        scopes: z.union([z.string(), z.array(z.string())]).optional(),
      })
      .passthrough(),
  ]);

const GitHubPlatformAppSecretSchema = z
  .object({
    provider: z.literal("github").optional(),
    appId: z.union([z.string().min(1), z.number().int().positive()]),
    privateKey: z.string().min(1),
    apiBase: z.string().url().optional(),
    apiVersion: z.string().min(1).optional(),
  })
  .passthrough();

const GitHubConnectionConfigSchema = z
  .object({
    github: z
      .object({
        pageLimit: z.number().int().positive().max(100).optional(),
        maxRepositories: z.number().int().positive().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export type BuildGitHubConnectorResult = {
  registry: ConnectorRegistry;
  github: Connector;
};

function factoryError(
  code: string,
  message: string,
  statusHint = 400,
): AppResult<never> {
  return err({ code, message, statusHint });
}

async function readPlatformAppSecret(): Promise<AppResult<GitHubAppCredentials>> {
  try {
    const parsed = GitHubPlatformAppSecretSchema.parse(
      JSON.parse(await readSecret(githubPlatformSecretName())),
    );
    return ok({
      appId: String(parsed.appId),
      privateKey: parsed.privateKey,
      ...(parsed.apiBase ? { apiBase: parsed.apiBase } : {}),
      ...(parsed.apiVersion ? { apiVersion: parsed.apiVersion } : {}),
    });
  } catch (cause) {
    return factoryError(
      "GITHUB_PLATFORM_CREDENTIAL_UNREADABLE",
      cause instanceof Error ? cause.message : "Could not read GitHub platform App credential.",
      500,
    );
  }
}

export async function validateGitHubInstallation(args: {
  installationId: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<true>> {
  const platform = await readPlatformAppSecret();
  if (!platform.ok) return platform;

  const token = await createGitHubInstallationAccessToken({
    installationId: args.installationId,
    credentials: platform.data,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  });
  if (!token.ok) return token;

  const client = createGitHubTransport({
    getInstallationToken: async () => ok(token.data.token),
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
    options: {
      ...(platform.data.apiBase ? { apiBase: platform.data.apiBase } : {}),
      ...(platform.data.apiVersion ? { apiVersion: platform.data.apiVersion } : {}),
      pageLimit: 1,
      maxRepositories: 1,
    },
  });
  const probe = await client.probe();
  if (!probe.ok) return probe;
  return ok(true);
}

export async function buildGitHubConnector(args: {
  workspaceId: string;
  providerAccountId: string;
  registry?: ConnectorRegistry;
  fetcher?: typeof fetch;
  synthesize?: GitHubSynthesize;
}): Promise<AppResult<BuildGitHubConnectorResult>> {
  const account = await prisma.providerAccount.findFirst({
    where: {
      id: args.providerAccountId,
      workspaceId: args.workspaceId,
      provider: "GITHUB",
    },
    select: {
      id: true,
      status: true,
      credentialId: true,
      connection: { select: { credentialId: true, metadata: true } },
    },
  });
  if (!account) {
    return factoryError("PROVIDER_ACCOUNT_NOT_FOUND", "GitHub account was not found.", 404);
  }
  if (account.status !== "READY") {
    return factoryError("PROVIDER_ACCOUNT_NOT_READY", "GitHub account needs to be reconnected.", 412);
  }
  const credentialId = account.credentialId ?? account.connection.credentialId;
  if (!credentialId) {
    return factoryError("PROVIDER_CREDENTIAL_MISSING", "GitHub account has no credential.", 412);
  }

  let secret: z.infer<typeof GitHubCredentialSecretSchema>;
  try {
    secret = GitHubCredentialSecretSchema.parse(
      JSON.parse(await readSecret(`cred_${credentialId}`)),
    );
  } catch (cause) {
    return factoryError(
      "PROVIDER_CREDENTIAL_UNREADABLE",
      cause instanceof Error ? cause.message : "Could not read GitHub credential.",
      500,
    );
  }

  const grantedScopes = normalizeGrantedScopes(secret.scopes, GITHUB_REQUIRED_PERMISSIONS);
  const oauthAccessToken =
    "accessToken" in secret && typeof secret.accessToken === "string"
      ? secret.accessToken
      : null;
  const platform = oauthAccessToken ? null : await readPlatformAppSecret();
  if (platform && !platform.ok) return platform;

  const parsedConfig = GitHubConnectionConfigSchema.safeParse(account.connection.metadata ?? {});
  const transportOptions: GitHubTransportOptions = {
    ...(platform?.data.apiBase ? { apiBase: platform.data.apiBase } : {}),
    ...(platform?.data.apiVersion ? { apiVersion: platform.data.apiVersion } : {}),
  };
  if (parsedConfig.success) {
    const pageLimit = parsedConfig.data.github?.pageLimit;
    const maxRepositories = parsedConfig.data.github?.maxRepositories;
    if (pageLimit) transportOptions.pageLimit = pageLimit;
    if (maxRepositories) transportOptions.maxRepositories = maxRepositories;
  }

  const usingOAuth = Boolean(oauthAccessToken);
  const getInstallationToken = async (): Promise<AppResult<string>> => {
    if (oauthAccessToken) return ok(oauthAccessToken);

    const token = await createGitHubInstallationAccessToken({
      installationId: String(secret.installationId),
      credentials: platform!.data,
      ...(args.fetcher ? { fetcher: args.fetcher } : {}),
    });
    if (!token.ok) return token;
    return ok(token.data.token);
  };

  const client = createGitHubTransport({
    getInstallationToken,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
    options: {
      ...transportOptions,
      repositorySource: usingOAuth ? "user" : "installation",
    },
  });
  const github = new GitHubConnector({
    client,
    scopes: grantedScopes,
    ...(args.synthesize ? { synthesize: args.synthesize } : {}),
  });

  const registry = args.registry ?? new ConnectorRegistry();
  registry.register("github", github);

  return ok({ registry, github });
}
