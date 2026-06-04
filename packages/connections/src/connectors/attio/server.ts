// Live Attio connector factory. Resolves a READY ATTIO ProviderAccount, reads its OAuth access token
// from the vault by cred_<id>, wires the Attio REST transport, and registers the connector under
// "attio". Attio's documented OAuth token response returns an access_token; healthCheck() uses token
// introspection to confirm it remains active.
//
// PRIVACY: the token is read from the vault only, never from the DB, and is never logged. DB rows hold
// only credential references plus non-sensitive metadata.

import { z } from "zod";
import { err, ok, type AppResult } from "@connectai/result";
import { prisma } from "@connectai/database";
import { readSecret } from "@connectai/vault";
import { ConnectorRegistry, type Connector } from "@connectai/connectors-core";
import { AttioConnector, type AttioSynthesize } from "../attio-connector.js";
import { createAttioTransport, type AttioTransportOptions } from "./transport.js";
import { normalizeGrantedScopes } from "../connector-helpers.js";
import { ATTIO_REQUIRED_READ_SCOPES } from "./scopes.js";

const AttioCredentialSecretSchema = z
  .object({
    provider: z.literal("attio").optional(),
    accessToken: z.string().min(1),
    workspaceId: z.string().optional(),
    scopes: z.union([z.string(), z.array(z.string())]).optional(),
  })
  .passthrough();

const AttioConnectionConfigSchema = z
  .object({
    attio: z
      .object({
        objects: z.array(z.string()).optional(),
        pageLimit: z.number().int().positive().optional(),
      })
      .passthrough()
      .optional(),
    objects: z.array(z.string()).optional(),
    pageLimit: z.number().int().positive().optional(),
  })
  .passthrough();

export type BuildAttioConnectorResult = {
  registry: ConnectorRegistry;
  attio: Connector;
};

export async function buildAttioConnector(args: {
  workspaceId: string;
  providerAccountId: string;
  registry?: ConnectorRegistry;
  fetcher?: typeof fetch;
  synthesize?: AttioSynthesize;
}): Promise<AppResult<BuildAttioConnectorResult>> {
  const account = await prisma.providerAccount.findFirst({
    where: {
      id: args.providerAccountId,
      workspaceId: args.workspaceId,
      provider: "ATTIO",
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
      message: "Attio account was not found.",
      statusHint: 404,
    });
  }
  if (account.status !== "READY") {
    return err({
      code: "PROVIDER_ACCOUNT_NOT_READY",
      message: "Attio account needs to be reconnected.",
      statusHint: 412,
    });
  }
  const credentialId = account.credentialId ?? account.connection.credentialId;
  if (!credentialId) {
    return err({
      code: "PROVIDER_CREDENTIAL_MISSING",
      message: "Attio account has no credential.",
      statusHint: 412,
    });
  }

  let secret: z.infer<typeof AttioCredentialSecretSchema>;
  try {
    secret = AttioCredentialSecretSchema.parse(
      JSON.parse(await readSecret(`cred_${credentialId}`)),
    );
  } catch (cause) {
    return err({
      code: "PROVIDER_CREDENTIAL_UNREADABLE",
      message: cause instanceof Error ? cause.message : "Could not read Attio credential.",
      statusHint: 500,
    });
  }

  const parsedConfig = AttioConnectionConfigSchema.safeParse(account.connection.metadata ?? {});
  const transportOptions: AttioTransportOptions = {};
  if (parsedConfig.success) {
    const objects = parsedConfig.data.attio?.objects ?? parsedConfig.data.objects;
    const pageLimit = parsedConfig.data.attio?.pageLimit ?? parsedConfig.data.pageLimit;
    if (objects) transportOptions.objects = objects;
    if (pageLimit) transportOptions.pageLimit = pageLimit;
  }

  const client = createAttioTransport({
    accessToken: secret.accessToken,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
    options: transportOptions,
  });
  const attio = new AttioConnector({
    client,
    scopes: normalizeGrantedScopes(secret.scopes, ATTIO_REQUIRED_READ_SCOPES),
    ...(args.synthesize ? { synthesize: args.synthesize } : {}),
  });

  const registry = args.registry ?? new ConnectorRegistry();
  registry.register("attio", attio);

  return ok({ registry, attio });
}
