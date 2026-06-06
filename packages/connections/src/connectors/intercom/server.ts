// Live Intercom connector factory. Resolves a READY INTERCOM ProviderAccount, reads its OAuth bearer
// token from the vault by `cred_<id>`, wires the REST transport, and registers the connector under
// `intercom`.
//
// PRIVACY: the access token is read from the vault only, never from the DB, and is never logged. The
// DB row holds only credential metadata. Raw Intercom conversation text is fetched by the transport and,
// under GOVERNED-RAW (database rules section 2), windowed by IntercomConnector.read() onto the durable
// LakeRecord.rawChunks substrate; every other emitted field stays synthesized or handle-only.

import { z } from "zod";
import { err, ok, type AppResult } from "@connectai/result";
import { prisma } from "@connectai/database";
import { readSecret } from "@connectai/vault";
import { ConnectorRegistry, type Connector } from "@connectai/connectors-core";
import {
  IntercomConnector,
  type IntercomSynthesize,
} from "../intercom-connector.js";
import {
  createIntercomTransport,
  type IntercomTransportOptions,
} from "./transport.js";
import { normalizeGrantedScopes } from "../connector-helpers.js";

const INTERCOM_REQUIRED_SCOPES = ["read_conversations"];

const IntercomCredentialSecretSchema = z
  .object({
    provider: z.literal("intercom").optional(),
    accessToken: z.string().min(1),
    scopes: z.union([z.string(), z.array(z.string())]).optional(),
  })
  .passthrough();

const IntercomConnectionConfigSchema = z
  .object({
    intercom: z
      .object({ intercomVersion: z.string().optional() })
      .passthrough()
      .optional(),
    intercomVersion: z.string().optional(),
  })
  .passthrough();

export type BuildIntercomConnectorResult = {
  registry: ConnectorRegistry;
  intercom: Connector;
};

export async function buildIntercomConnector(args: {
  workspaceId: string;
  providerAccountId: string;
  registry?: ConnectorRegistry;
  fetcher?: typeof fetch;
  synthesize?: (input: { text: string }) => Promise<string>;
}): Promise<AppResult<BuildIntercomConnectorResult>> {
  const account = await prisma.providerAccount.findFirst({
    where: {
      id: args.providerAccountId,
      workspaceId: args.workspaceId,
      provider: "INTERCOM",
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
      message: "Intercom account was not found.",
      statusHint: 404,
    });
  }
  if (account.status !== "READY") {
    return err({
      code: "PROVIDER_ACCOUNT_NOT_READY",
      message: "Intercom account needs to be reconnected.",
      statusHint: 412,
    });
  }
  const credentialId = account.credentialId ?? account.connection.credentialId;
  if (!credentialId) {
    return err({
      code: "PROVIDER_CREDENTIAL_MISSING",
      message: "Intercom account has no credential.",
      statusHint: 412,
    });
  }

  let secret: z.infer<typeof IntercomCredentialSecretSchema>;
  try {
    secret = IntercomCredentialSecretSchema.parse(
      JSON.parse(await readSecret(`cred_${credentialId}`)),
    );
  } catch (cause) {
    return err({
      code: "PROVIDER_CREDENTIAL_UNREADABLE",
      message: cause instanceof Error ? cause.message : "Could not read Intercom credential.",
      statusHint: 500,
    });
  }

  const grantedScopes = normalizeGrantedScopes(secret.scopes, INTERCOM_REQUIRED_SCOPES);

  const parsedConfig = IntercomConnectionConfigSchema.safeParse(account.connection.metadata ?? {});
  const transportOptions: IntercomTransportOptions = {};
  if (parsedConfig.success) {
    const intercomVersion =
      parsedConfig.data.intercom?.intercomVersion ?? parsedConfig.data.intercomVersion;
    if (intercomVersion) transportOptions.intercomVersion = intercomVersion;
  }

  const client = createIntercomTransport({
    token: secret.accessToken,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
    options: transportOptions,
  });
  const synthesize: IntercomSynthesize | undefined = args.synthesize
    ? (input) => args.synthesize!({ text: input.text })
    : undefined;
  const intercom = new IntercomConnector({
    client,
    scopes: grantedScopes,
    ...(synthesize ? { synthesize } : {}),
  });

  const registry = args.registry ?? new ConnectorRegistry();
  registry.register("intercom", intercom);

  return ok({ registry, intercom });
}
