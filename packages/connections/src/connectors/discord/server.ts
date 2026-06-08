// Live Discord connector factory: the key-paste analogue of buildGranolaConnector. Resolves a READY
// DISCORD ProviderAccount, reads its bot token (+ optional channel/guild config) from the vault by
// `cred_<id>`, wires the bot-token transport, and registers the connector under 'discord'. Like Granola
// the bot token is a static credential (no OAuth refresh): healthCheck() pings /users/@me to confirm it
// is still valid.
//
// PRIVACY (database rules section 5): the bot token is read from the vault only, never from the db, and
// is never logged. The db row holds only the vault credential reference + non-sensitive metadata.

import { z } from "zod";
import { err, ok, type AppResult } from "@connectai/result";
import { prisma } from "@connectai/database";
import { readSecret } from "@connectai/vault";
import { ConnectorRegistry, type Connector } from "@connectai/connectors-core";
import {
  DiscordConnector,
  DISCORD_CONNECTOR_SCOPES,
  type DiscordSynthesize,
} from "../discord-connector.js";
import { createDiscordTransport } from "./transport.js";

// The vault credential payload for a Discord account: the bot token plus an optional guild / channel
// allowlist captured at connect time. `passthrough` tolerates extra metadata without failing the parse.
const DiscordCredentialSecretSchema = z
  .object({
    provider: z.literal("discord").optional(),
    botToken: z.string().min(1),
    guildIds: z.array(z.string()).optional(),
    channelIds: z.array(z.string()).optional(),
  })
  .passthrough();

export type BuildDiscordConnectorResult = {
  registry: ConnectorRegistry;
  discord: Connector;
};

export async function buildDiscordConnector(args: {
  workspaceId: string;
  providerAccountId: string;
  registry?: ConnectorRegistry;
  fetcher?: typeof fetch;
  // Optional override for the raw->derived synthesizer. When omitted, DiscordConnector uses its
  // body-free default. The live ingest path injects the local-model synthesizer so read() returns
  // derived CONTENT. The connector package stays free of @connectai/inference: it is injected from the host.
  synthesize?: DiscordSynthesize;
}): Promise<AppResult<BuildDiscordConnectorResult>> {
  const account = await prisma.providerAccount.findFirst({
    where: {
      id: args.providerAccountId,
      workspaceId: args.workspaceId,
      provider: "DISCORD",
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
      message: "Discord account was not found.",
      statusHint: 404,
    });
  }
  if (account.status !== "READY") {
    return err({
      code: "PROVIDER_ACCOUNT_NOT_READY",
      message: "Discord account needs to be reconnected.",
      statusHint: 412,
    });
  }
  const credentialId = account.credentialId ?? account.connection.credentialId;
  if (!credentialId) {
    return err({
      code: "PROVIDER_CREDENTIAL_MISSING",
      message: "Discord account has no credential.",
      statusHint: 412,
    });
  }

  let secret: z.infer<typeof DiscordCredentialSecretSchema>;
  try {
    secret = DiscordCredentialSecretSchema.parse(
      JSON.parse(await readSecret(`cred_${credentialId}`)),
    );
  } catch (cause) {
    return err({
      code: "PROVIDER_CREDENTIAL_UNREADABLE",
      message: cause instanceof Error ? cause.message : "Could not read Discord credential.",
      statusHint: 500,
    });
  }

  const client = createDiscordTransport({
    botToken: secret.botToken,
    ...(secret.guildIds ? { guildIds: secret.guildIds } : {}),
    ...(secret.channelIds ? { channelIds: secret.channelIds } : {}),
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  });
  const discord = new DiscordConnector({
    client,
    scopes: [...DISCORD_CONNECTOR_SCOPES],
    ...(args.synthesize ? { synthesize: args.synthesize } : {}),
  });

  const registry = args.registry ?? new ConnectorRegistry();
  registry.register("discord", discord);

  return ok({ registry, discord });
}
