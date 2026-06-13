// Live Paperclip connector factory. Resolves a READY PAPERCLIP ProviderAccount, reads its durable read
// token + base URL + companyId from the vault by cred_<id>, wires the (GET-only) Paperclip transport,
// and registers the connector under "paperclip". No token refresh: the read token is durable (CON-76),
// so the credential is used directly with no rotation.
//
// PRIVACY: the token lives only in the vault. The DB row holds only the vault credential reference and
// non-sensitive metadata. The token is never logged. Paperclip stays the system of record (read-only).

import { z } from "zod";
import { err, ok, type AppResult } from "@connectai/result";
import { prisma } from "@connectai/database";
import { readSecret } from "@connectai/vault";
import { ConnectorRegistry, type Connector } from "@connectai/connectors-core";
import { PaperclipConnector, type PaperclipSynthesize } from "../paperclip-connector.js";
import { createPaperclipTransport, type PaperclipTransportOptions } from "./transport.js";

// The BYO Paperclip credential (CON-76 / CON-78): a durable read token, the operator base URL (host or
// IP), and the companyId whose issues this connection ingests. No refresh token (the read key is durable).
const PaperclipCredentialSecretSchema = z
  .object({
    provider: z.literal("paperclip").optional(),
    token: z.string(),
    baseUrl: z.string(),
    companyId: z.string(),
  })
  .passthrough();

const PaperclipConnectionConfigSchema = z
  .object({
    paperclip: z
      .object({ pageLimit: z.number().int().positive().optional() })
      .passthrough()
      .optional(),
    pageLimit: z.number().int().positive().optional(),
  })
  .passthrough();

export type BuildPaperclipConnectorResult = {
  registry: ConnectorRegistry;
  paperclip: Connector;
};

export async function buildPaperclipConnector(args: {
  workspaceId: string;
  providerAccountId: string;
  registry?: ConnectorRegistry;
  fetcher?: typeof fetch;
  synthesize?: PaperclipSynthesize;
}): Promise<AppResult<BuildPaperclipConnectorResult>> {
  const account = await prisma.providerAccount.findFirst({
    where: {
      id: args.providerAccountId,
      workspaceId: args.workspaceId,
      provider: "PAPERCLIP",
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
      message: "Paperclip account was not found.",
      statusHint: 404,
    });
  }
  if (account.status !== "READY") {
    return err({
      code: "PROVIDER_ACCOUNT_NOT_READY",
      message: "Paperclip account needs to be reconnected.",
      statusHint: 412,
    });
  }
  const credentialId = account.credentialId ?? account.connection.credentialId;
  if (!credentialId) {
    return err({
      code: "PROVIDER_CREDENTIAL_MISSING",
      message: "Paperclip account has no credential.",
      statusHint: 412,
    });
  }

  let secret: z.infer<typeof PaperclipCredentialSecretSchema>;
  try {
    secret = PaperclipCredentialSecretSchema.parse(
      JSON.parse(await readSecret(`cred_${credentialId}`)),
    );
  } catch (cause) {
    return err({
      code: "PROVIDER_CREDENTIAL_UNREADABLE",
      message: cause instanceof Error ? cause.message : "Could not read Paperclip credential.",
      statusHint: 500,
    });
  }

  const parsedConfig = PaperclipConnectionConfigSchema.safeParse(account.connection.metadata ?? {});
  const transportOptions: PaperclipTransportOptions = {};
  if (parsedConfig.success) {
    const cfg = parsedConfig.data.paperclip ?? parsedConfig.data;
    if (cfg.pageLimit) transportOptions.pageLimit = cfg.pageLimit;
  }

  const client = createPaperclipTransport({
    baseUrl: secret.baseUrl,
    token: secret.token,
    companyId: secret.companyId,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
    options: transportOptions,
  });
  const paperclip = new PaperclipConnector({
    client,
    ...(args.synthesize ? { synthesize: args.synthesize } : {}),
  });

  const registry = args.registry ?? new ConnectorRegistry();
  registry.register("paperclip", paperclip);

  return ok({ registry, paperclip });
}
