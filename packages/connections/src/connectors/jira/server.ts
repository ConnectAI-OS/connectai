// Live Jira connector factory. Resolves a READY JIRA ProviderAccount, reads its Atlassian OAuth
// refresh token and cloudId from the vault by cred_<id>, refreshes a short-lived access token, wires
// the Jira transport, and registers the connector under "jira".
//
// PRIVACY: tokens live only in the vault. The DB row holds only the vault credential reference and
// non-sensitive metadata. Rotated refresh tokens are written back to the same vault secret.

import { z } from "zod";
import { err, ok, type AppResult } from "@connectai/result";
import { prisma } from "@connectai/database";
import { readSecret, writeSecret } from "@connectai/vault";
import { ConnectorRegistry, type Connector } from "@connectai/connectors-core";
import {
  JiraConnector,
  JIRA_DEFAULT_SCOPES,
  type JiraSynthesize,
} from "../jira-connector.js";
import { createJiraTransport, type JiraTransportOptions } from "./transport.js";
import { normalizeGrantedScopes } from "../connector-helpers.js";
import { refreshAtlassianAccessToken } from "../../oauth/refresh.js";

const JiraCredentialSecretSchema = z
  .object({
    provider: z.literal("jira").optional(),
    refreshToken: z.string().min(1),
    cloudId: z.string().min(1),
    siteUrl: z.string().url().optional(),
    scopes: z.union([z.string(), z.array(z.string())]).optional(),
  })
  .passthrough();

const JiraConnectionConfigSchema = z
  .object({
    jira: z
      .object({
        jql: z.string().optional(),
        maxResults: z.number().int().positive().optional(),
      })
      .passthrough()
      .optional(),
    jql: z.string().optional(),
    maxResults: z.number().int().positive().optional(),
  })
  .passthrough();

export type BuildJiraConnectorResult = {
  registry: ConnectorRegistry;
  jira: Connector;
};

export async function buildJiraConnector(args: {
  workspaceId: string;
  providerAccountId: string;
  registry?: ConnectorRegistry;
  fetcher?: typeof fetch;
  synthesize?: JiraSynthesize;
}): Promise<AppResult<BuildJiraConnectorResult>> {
  const account = await prisma.providerAccount.findFirst({
    where: {
      id: args.providerAccountId,
      workspaceId: args.workspaceId,
      provider: "JIRA",
    },
    select: {
      id: true,
      status: true,
      credentialId: true,
      connection: { select: { credentialId: true, metadata: true } },
    },
  });
  if (!account) {
    return err({
      code: "PROVIDER_ACCOUNT_NOT_FOUND",
      message: "Jira account was not found.",
      statusHint: 404,
    });
  }
  if (account.status !== "READY") {
    return err({
      code: "PROVIDER_ACCOUNT_NOT_READY",
      message: "Jira account needs to be reconnected.",
      statusHint: 412,
    });
  }
  const credentialId = account.credentialId ?? account.connection.credentialId;
  if (!credentialId) {
    return err({
      code: "PROVIDER_CREDENTIAL_MISSING",
      message: "Jira account has no credential.",
      statusHint: 412,
    });
  }

  let secret: z.infer<typeof JiraCredentialSecretSchema>;
  try {
    secret = JiraCredentialSecretSchema.parse(
      JSON.parse(await readSecret(`cred_${credentialId}`)),
    );
  } catch (cause) {
    return err({
      code: "PROVIDER_CREDENTIAL_UNREADABLE",
      message: cause instanceof Error ? cause.message : "Could not read Jira credential.",
      statusHint: 500,
    });
  }

  const refreshed = await refreshAtlassianAccessToken({
    refreshToken: secret.refreshToken,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  });
  if (!refreshed.ok) return refreshed;

  if (refreshed.data.refreshToken && refreshed.data.refreshToken !== secret.refreshToken) {
    secret = { ...secret, refreshToken: refreshed.data.refreshToken };
    try {
      await writeSecret(`cred_${credentialId}`, JSON.stringify(secret));
    } catch (cause) {
      return err({
        code: "PROVIDER_CREDENTIAL_WRITE_FAILED",
        message: cause instanceof Error ? cause.message : "Could not update Jira credential.",
        statusHint: 500,
      });
    }
  }

  const grantedScopes = normalizeGrantedScopes(secret.scopes, JIRA_DEFAULT_SCOPES);

  const parsedConfig = JiraConnectionConfigSchema.safeParse(account.connection.metadata ?? {});
  const transportOptions: JiraTransportOptions = {};
  if (parsedConfig.success) {
    const cfg = parsedConfig.data.jira ?? parsedConfig.data;
    if (cfg.jql) transportOptions.jql = cfg.jql;
    if (cfg.maxResults) transportOptions.maxResults = cfg.maxResults;
  }

  const client = createJiraTransport({
    accessToken: refreshed.data.accessToken,
    cloudId: secret.cloudId,
    ...(secret.siteUrl ? { siteUrl: secret.siteUrl } : {}),
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
    options: transportOptions,
  });
  const jira = new JiraConnector({
    client,
    scopes: grantedScopes,
    ...(args.synthesize ? { synthesize: args.synthesize } : {}),
  });

  const registry = args.registry ?? new ConnectorRegistry();
  registry.register("jira", jira);

  return ok({ registry, jira });
}
