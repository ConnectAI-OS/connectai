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

// Remote-modality tuning (CON-83) lives in the non-secret connection metadata, not the vault payload:
// retry count, backoff, and per-attempt timeout for a slow / flaky public-HTTPS deployment. All optional
// with hardened defaults; an operator only overrides them for an unusually latent remote.
const PaperclipTuningSchema = z.object({
  pageLimit: z.number().int().positive().optional(),
  maxAttempts: z.number().int().positive().optional(),
  baseDelayMs: z.number().int().nonnegative().optional(),
  maxBackoffMs: z.number().int().nonnegative().optional(),
  timeoutMs: z.number().int().nonnegative().optional(),
});

const PaperclipConnectionConfigSchema = z
  .object({
    paperclip: PaperclipTuningSchema.passthrough().optional(),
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
    // Prefer the nested `paperclip` block; fall back to top-level keys. Re-validate the merged candidate
    // through the tuning schema so every value is a clean number (or absent) before it reaches options.
    const merged = { ...parsedConfig.data, ...(parsedConfig.data.paperclip ?? {}) };
    const tuning = PaperclipTuningSchema.safeParse(merged);
    if (tuning.success) {
      const t = tuning.data;
      if (t.pageLimit !== undefined) transportOptions.pageLimit = t.pageLimit;
      if (t.maxAttempts !== undefined) transportOptions.maxAttempts = t.maxAttempts;
      if (t.baseDelayMs !== undefined) transportOptions.baseDelayMs = t.baseDelayMs;
      if (t.maxBackoffMs !== undefined) transportOptions.maxBackoffMs = t.maxBackoffMs;
      if (t.timeoutMs !== undefined) transportOptions.timeoutMs = t.timeoutMs;
    }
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
