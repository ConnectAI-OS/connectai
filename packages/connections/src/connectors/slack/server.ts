// Live Slack connector factory: the OAuth-token analogue of buildGranolaConnector. Resolves a READY
// SLACK ProviderAccount, reads its bot/user token (xoxb / xoxp) from the vault by `cred_<id>`, wires
// the transport, and registers the connector under 'slack'. Unlike the Google factory there is NO
// OAuth refresh: Slack bot/user tokens do not expire on a timer (no refresh-token rotation in the
// classic grant). They stay valid until the install is revoked, so healthCheck() pings auth.test to
// confirm the token is still live (SLACK_CONNECTOR.md sections 3, 9).
//
// PRIVACY (database rules section 5): the token is read from the vault only, never from the db, and is
// never logged. The db row holds only the vault credential reference + non-sensitive metadata (the
// granted scopes, the opt-in conversation config).

import { z } from "zod";
import { err, ok, type AppResult } from "@connectai/result";
import { prisma } from "@connectai/database";
import { readSecret } from "@connectai/vault";
import { ConnectorRegistry, type Connector } from "@connectai/connectors-core";
import { SlackConnector, type SlackSynthesize } from "../slack-connector.js";
import { createSlackTransport, type SlackTransportOptions } from "./transport.js";
import { normalizeGrantedScopes } from "../connector-helpers.js";

// The vault credential payload for a Slack account: the OAuth v2 bot (preferred) or user token, plus
// the optionally-recorded granted scopes. `passthrough` tolerates extra metadata without failing the
// parse. Either botToken or userToken must be present.
const SlackCredentialSecretSchema = z
  .object({
    provider: z.literal("slack").optional(),
    botToken: z.string().min(1).optional(),
    userToken: z.string().min(1).optional(),
    scopes: z.union([z.string(), z.array(z.string())]).optional(),
  })
  .passthrough()
  .refine((value) => Boolean(value.botToken ?? value.userToken), {
    message: "Slack credential must carry a botToken or userToken",
  });

// The opt-in conversation config read off the connection metadata (private channels / DMs). Public
// channels are always ingested; the rest are included only when enabled (SLACK_CONNECTOR.md section
// 14). Stored under ProviderConnection.metadata.slack (Connection.config in spec terms; the F4 row
// carries the opt-in shape as connection metadata).
const SlackConnectionConfigSchema = z
  .object({
    slack: z
      .object({ conversationTypes: z.array(z.string()).optional() })
      .passthrough()
      .optional(),
    conversationTypes: z.array(z.string()).optional(),
  })
  .passthrough();

export type BuildSlackConnectorResult = {
  registry: ConnectorRegistry;
  slack: Connector;
};

export async function buildSlackConnector(args: {
  workspaceId: string;
  providerAccountId: string;
  registry?: ConnectorRegistry;
  fetcher?: typeof fetch;
  // Optional override for the raw->derived synthesizer. When omitted, SlackConnector uses its
  // body-free default. The live ingest path injects the local-model synthesizer so read() returns
  // derived CONTENT. The connector package stays free of @connectai/inference: it is injected from the host.
  synthesize?: SlackSynthesize;
}): Promise<AppResult<BuildSlackConnectorResult>> {
  const account = await prisma.providerAccount.findFirst({
    where: {
      id: args.providerAccountId,
      workspaceId: args.workspaceId,
      provider: "SLACK",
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
      message: "Slack account was not found.",
      statusHint: 404,
    });
  }
  if (account.status !== "READY") {
    return err({
      code: "PROVIDER_ACCOUNT_NOT_READY",
      message: "Slack account needs to be reconnected.",
      statusHint: 412,
    });
  }
  const credentialId = account.credentialId ?? account.connection.credentialId;
  if (!credentialId) {
    return err({
      code: "PROVIDER_CREDENTIAL_MISSING",
      message: "Slack account has no credential.",
      statusHint: 412,
    });
  }

  let secret: z.infer<typeof SlackCredentialSecretSchema>;
  try {
    secret = SlackCredentialSecretSchema.parse(
      JSON.parse(await readSecret(`cred_${credentialId}`)),
    );
  } catch (cause) {
    return err({
      code: "PROVIDER_CREDENTIAL_UNREADABLE",
      message: cause instanceof Error ? cause.message : "Could not read Slack credential.",
      statusHint: 500,
    });
  }

  // Bot token preferred; fall back to a user token (DMs require user context). Validated non-empty by
  // the schema refine above.
  const token = secret.botToken ?? secret.userToken!;
  const grantedScopes = normalizeGrantedScopes(secret.scopes, SLACK_REQUIRED_READ_SCOPES);

  // Opt-in conversation types from the connection metadata (public channels always; private / DM only
  // when enabled). A malformed config degrades to public-only rather than failing the build.
  const parsedConfig = SlackConnectionConfigSchema.safeParse(account.connection.metadata ?? {});
  const transportOptions: SlackTransportOptions = {};
  if (parsedConfig.success) {
    const conversationTypes =
      parsedConfig.data.slack?.conversationTypes ?? parsedConfig.data.conversationTypes;
    if (conversationTypes) transportOptions.conversationTypes = conversationTypes;
  }

  const client = createSlackTransport({
    token,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
    options: transportOptions,
  });
  const slack = new SlackConnector({
    client,
    scopes: grantedScopes,
    ...(args.synthesize ? { synthesize: args.synthesize } : {}),
  });

  const registry = args.registry ?? new ConnectorRegistry();
  registry.register("slack", slack);

  return ok({ registry, slack });
}

// The MVP required-read scopes, used as the fallback when the credential did not record granted scopes.
const SLACK_REQUIRED_READ_SCOPES = ["channels:read", "channels:history", "users:read"];
