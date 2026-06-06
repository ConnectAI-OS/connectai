// Discord bot-token onboarding service. Discord USER OAuth cannot read channel message history over
// REST, so Discord is a bot-token API connector (modeled on connect-granola): the owner creates a
// Discord application + bot, enables the Message Content intent, invites the bot (with Read Message
// History) to the server, and pastes the BOT TOKEN. This validates the token with a live /users/@me
// ping, writes it to the vault, and creates the READY Credential / ProviderConnection / ProviderAccount
// + brain Connection so the generic sync loop (buildLiveSyncEffects -> buildDiscordConnector) ingests
// the workspace's Discord channel messages.
//
// PRIVACY (database.md section 5): the bot token lives only in the vault under cred_<id>; the DB row
// holds metadata only, never the token, never in logs.
//
// TENANCY: every write runs inside runWithWorkspace so the $extends default-deny backstop sees the
// active tenant. A workspace can only ever create its own rows (workspaceId is the session-bound
// tenant, never client input, passed by the controller from req.workspaceId).

import { ok, err, type AppResult } from "@connectai/result";
import {
  runWithWorkspace,
  CredentialType,
  ExternalProvider,
  ProviderAccountKind,
  type PrismaClient,
} from "@connectai/database";
import { saveCredential } from "@connectai/vault";
import { createDiscordTransport } from "@connectai/connections";

const DISCORD_CONNECTOR_KEY = "discord";
// One Discord bot per workspace for MVP; a stable externalAccountId for the account unique key.
const EXTERNAL_ACCOUNT_ID = "discord-bot";
const ACCOUNT_URL = "https://discord.com/channels/@me";
const SOURCE = "connect-discord-route";

export type ConnectDiscordResult = {
  provider: "DISCORD";
  status: "READY";
  providerConnectionId: string;
  brainConnectionId: string;
};

export async function connectDiscordWithBotToken(
  prisma: PrismaClient,
  args: {
    workspaceId: string;
    botToken: string;
    guildIds?: string[];
    channelIds?: string[];
    fetcher?: typeof fetch;
  },
): Promise<AppResult<ConnectDiscordResult>> {
  const botToken = args.botToken.trim();
  if (botToken.length === 0) {
    return err({
      code: "DISCORD_BOT_TOKEN_REQUIRED",
      message: "A Discord bot token is required.",
      statusHint: 400,
    });
  }

  // Validate the token with a live /users/@me ping: reject an invalid token rather than create a dead
  // connection. (This does not require the Message Content intent; that is checked at read time.)
  const probe = await createDiscordTransport({
    botToken,
    ...(args.guildIds ? { guildIds: args.guildIds } : {}),
    ...(args.channelIds ? { channelIds: args.channelIds } : {}),
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  }).healthCheck();
  if (!probe.ok) {
    return err({
      code: "DISCORD_BOT_TOKEN_INVALID",
      message:
        "The Discord bot token could not be validated. Create a Discord application + bot, copy the bot token (Bot, Reset Token), and try again.",
      statusHint: 400,
    });
  }

  const { workspaceId } = args;
  const displayName = "Discord";

  return runWithWorkspace(workspaceId, async (): Promise<AppResult<ConnectDiscordResult>> => {
    // saveCredential upserts the Credential metadata row + writes the token payload to the vault.
    const credential = await saveCredential(
      workspaceId,
      `${DISCORD_CONNECTOR_KEY}:default`,
      CredentialType.DISCORD_BOT,
      {
        provider: DISCORD_CONNECTOR_KEY,
        botToken,
        ...(args.guildIds && args.guildIds.length > 0 ? { guildIds: args.guildIds } : {}),
        ...(args.channelIds && args.channelIds.length > 0 ? { channelIds: args.channelIds } : {}),
      },
    );

    const connection = await prisma.providerConnection.upsert({
      where: { workspaceId_provider: { workspaceId, provider: ExternalProvider.DISCORD } },
      create: {
        workspaceId,
        provider: ExternalProvider.DISCORD,
        status: "READY",
        accountLabel: displayName,
        accountUrl: ACCOUNT_URL,
        credentialId: credential.id,
        metadata: { source: SOURCE },
      },
      update: {
        status: "READY",
        accountLabel: displayName,
        accountUrl: ACCOUNT_URL,
        credentialId: credential.id,
        metadata: { source: SOURCE },
      },
      select: { id: true },
    });

    // ProviderAccount: workspace-scoped findFirst + update-by-id / create (os-0 split, no upsert on
    // the workspaceId-less connectionId_kind_externalAccountId key).
    const existing = await prisma.providerAccount.findFirst({
      where: {
        workspaceId,
        connectionId: connection.id,
        kind: ProviderAccountKind.DISCORD_BOT,
        externalAccountId: EXTERNAL_ACCOUNT_ID,
      },
      select: { id: true },
    });
    if (existing) {
      await prisma.providerAccount.update({
        where: { id_workspaceId: { id: existing.id, workspaceId } },
        data: {
          credentialId: credential.id,
          status: "READY",
          displayName,
          accountUrl: ACCOUNT_URL,
          metadata: { source: SOURCE },
          lastError: null,
        },
      });
    } else {
      await prisma.providerAccount.create({
        data: {
          workspaceId,
          connectionId: connection.id,
          credentialId: credential.id,
          provider: ExternalProvider.DISCORD,
          kind: ProviderAccountKind.DISCORD_BOT,
          status: "READY",
          externalAccountId: EXTERNAL_ACCOUNT_ID,
          displayName,
          accountUrl: ACCOUNT_URL,
          metadata: { source: SOURCE },
          lastError: null,
        },
      });
    }

    // Ensure the brain Connection (connectorType 'discord', READY) so the generic sync tick picks it up.
    const connectorType = await prisma.connectorType.findUnique({
      where: { key: DISCORD_CONNECTOR_KEY },
      select: { id: true },
    });
    if (!connectorType) {
      return err({
        code: "DISCORD_CONNECTOR_TYPE_MISSING",
        message: "The Discord connector type is not seeded.",
        statusHint: 500,
      });
    }
    const existingConn = await prisma.connection.findFirst({
      where: { workspaceId, connectorTypeId: connectorType.id },
      select: { id: true },
    });
    let brainConnectionId: string;
    if (existingConn) {
      await prisma.connection.update({
        where: { id: existingConn.id },
        data: { status: "READY" },
      });
      brainConnectionId = existingConn.id;
    } else {
      const created = await prisma.connection.create({
        data: { workspaceId, connectorTypeId: connectorType.id, status: "READY", config: {} },
        select: { id: true },
      });
      brainConnectionId = created.id;
    }

    return ok({
      provider: "DISCORD",
      status: "READY",
      providerConnectionId: connection.id,
      brainConnectionId,
    });
  });
}
