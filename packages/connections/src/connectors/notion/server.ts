// Live Notion connector factory: the OAuth-token analogue of buildSlackConnector. Resolves a READY
// NOTION ProviderAccount, reads its bot access_token from the vault by `cred_<id>`, wires the
// transport, and registers the connector under 'notion'. Notion public-integration bot tokens are
// long-lived (newer OAuth issues a refresh_token, but the connector treats the access_token as the
// credential and maps a 401 to ACTION_REQUIRED), so there is NO timer-refresh loop: healthCheck()
// pings GET /v1/users/me to confirm the token is still live (NOTION_CONNECTOR.md sections 3.3, 9).
//
// PRIVACY (database rules section 5): the access_token is read from the vault only, never from the db,
// and is never logged. The db row holds only the vault credential reference + non-sensitive metadata
// (the granted capabilities, the pinned Notion-Version).

import { z } from "zod";
import { err, ok, type AppResult } from "@connectai/result";
import { prisma } from "@connectai/database";
import { readSecret } from "@connectai/vault";
import { ConnectorRegistry, type Connector } from "@connectai/connectors-core";
import { NotionConnector, type NotionSynthesize } from "../notion-connector.js";
import { createNotionTransport, type NotionTransportOptions } from "./transport.js";
import { normalizeGrantedScopes } from "../connector-helpers.js";

// The MVP required-read capabilities, used as the fallback when the credential did not record granted
// capabilities. Notion capabilities, NOT OAuth scopes: read content plus the WITHOUT-email user variant
// (NOTION_CONNECTOR.md sections 3.2, 6.3).
const NOTION_REQUIRED_CAPABILITIES = ["read_content", "read_user_no_email"];

// The vault credential payload for a Notion account: the bot access_token (and the optional botId /
// refreshToken / recorded granted capabilities). `passthrough` tolerates extra metadata without
// failing the parse.
const NotionCredentialSecretSchema = z
  .object({
    provider: z.literal("notion").optional(),
    accessToken: z.string().min(1),
    botId: z.string().optional(),
    scopes: z.union([z.string(), z.array(z.string())]).optional(),
  })
  .passthrough();

// The connection config read off the connection metadata: the pinned Notion-Version (NOTION_CONNECTOR.md
// section 5). A malformed config degrades to the transport default rather than failing the build.
const NotionConnectionConfigSchema = z
  .object({
    notion: z
      .object({ notionVersion: z.string().optional() })
      .passthrough()
      .optional(),
    notionVersion: z.string().optional(),
  })
  .passthrough();

export type BuildNotionConnectorResult = {
  registry: ConnectorRegistry;
  notion: Connector;
};

export async function buildNotionConnector(args: {
  workspaceId: string;
  providerAccountId: string;
  registry?: ConnectorRegistry;
  fetcher?: typeof fetch;
  // Optional override for the raw->derived synthesizer. When omitted, NotionConnector uses its
  // body-free default. The live ingest path injects the local-model synthesizer so read() returns
  // derived CONTENT. The connector package stays free of @connectai/inference: it is injected from the host.
  synthesize?: NotionSynthesize;
}): Promise<AppResult<BuildNotionConnectorResult>> {
  const account = await prisma.providerAccount.findFirst({
    where: {
      id: args.providerAccountId,
      workspaceId: args.workspaceId,
      provider: "NOTION",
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
      message: "Notion account was not found.",
      statusHint: 404,
    });
  }
  if (account.status !== "READY") {
    return err({
      code: "PROVIDER_ACCOUNT_NOT_READY",
      message: "Notion account needs to be reconnected.",
      statusHint: 412,
    });
  }
  const credentialId = account.credentialId ?? account.connection.credentialId;
  if (!credentialId) {
    return err({
      code: "PROVIDER_CREDENTIAL_MISSING",
      message: "Notion account has no credential.",
      statusHint: 412,
    });
  }

  let secret: z.infer<typeof NotionCredentialSecretSchema>;
  try {
    secret = NotionCredentialSecretSchema.parse(
      JSON.parse(await readSecret(`cred_${credentialId}`)),
    );
  } catch (cause) {
    return err({
      code: "PROVIDER_CREDENTIAL_UNREADABLE",
      message: cause instanceof Error ? cause.message : "Could not read Notion credential.",
      statusHint: 500,
    });
  }

  const token = secret.accessToken;
  const grantedScopes = normalizeGrantedScopes(secret.scopes, NOTION_REQUIRED_CAPABILITIES);

  // Pinned Notion-Version from the connection metadata when present; the transport default otherwise.
  const parsedConfig = NotionConnectionConfigSchema.safeParse(account.connection.metadata ?? {});
  const transportOptions: NotionTransportOptions = {};
  if (parsedConfig.success) {
    const notionVersion = parsedConfig.data.notion?.notionVersion ?? parsedConfig.data.notionVersion;
    if (notionVersion) transportOptions.notionVersion = notionVersion;
  }

  const client = createNotionTransport({
    token,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
    options: transportOptions,
  });
  const notion = new NotionConnector({
    client,
    scopes: grantedScopes,
    ...(args.synthesize ? { synthesize: args.synthesize } : {}),
  });

  const registry = args.registry ?? new ConnectorRegistry();
  registry.register("notion", notion);

  return ok({ registry, notion });
}
