// Live Granola connector factory: the key-paste analogue of buildServerConnectors. Resolves a READY
// GRANOLA ProviderAccount, reads its grn_ key from the vault by `cred_<id>`, wires the transport, and
// registers the connector under 'granola'. Unlike the Google factory there is no OAuth refresh: the
// grn_ key is a static credential, so healthCheck() pings the API to confirm the key is still valid.
//
// PRIVACY (database rules section 5): the grn_ key is read from the vault only, never from the db, and
// is never logged. The db row holds only the vault credential reference + non-sensitive metadata.

import { z } from "zod";
import { err, ok, type AppResult } from "@connectai/result";
import { prisma } from "@connectai/database";
import { readSecret } from "@connectai/vault";
import { ConnectorRegistry, type Connector } from "@connectai/connectors-core";
import { GranolaConnector, type GranolaSynthesize } from "../granola-connector.js";
import { createGranolaTransport } from "./transport.js";

// The vault credential payload for a Granola account: the static grn_ key. `passthrough` tolerates
// extra metadata without failing the parse.
const GranolaCredentialSecretSchema = z
  .object({
    provider: z.literal("granola").optional(),
    apiKey: z.string().min(1),
  })
  .passthrough();

export type BuildGranolaConnectorResult = {
  registry: ConnectorRegistry;
  granola: Connector;
};

export async function buildGranolaConnector(args: {
  workspaceId: string;
  providerAccountId: string;
  registry?: ConnectorRegistry;
  fetcher?: typeof fetch;
  // Optional override for the raw->derived synthesizer. When omitted, GranolaConnector uses its
  // body-free default. The live ingest path injects the local-model synthesizer so read() returns
  // derived CONTENT. The connector package stays free of @connectai/inference: it is injected from the host.
  synthesize?: GranolaSynthesize;
}): Promise<AppResult<BuildGranolaConnectorResult>> {
  const account = await prisma.providerAccount.findFirst({
    where: {
      id: args.providerAccountId,
      workspaceId: args.workspaceId,
      provider: "GRANOLA",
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
      message: "Granola account was not found.",
      statusHint: 404,
    });
  }
  if (account.status !== "READY") {
    return err({
      code: "PROVIDER_ACCOUNT_NOT_READY",
      message: "Granola account needs to be reconnected.",
      statusHint: 412,
    });
  }
  const credentialId = account.credentialId ?? account.connection.credentialId;
  if (!credentialId) {
    return err({
      code: "PROVIDER_CREDENTIAL_MISSING",
      message: "Granola account has no credential.",
      statusHint: 412,
    });
  }

  let secret: z.infer<typeof GranolaCredentialSecretSchema>;
  try {
    secret = GranolaCredentialSecretSchema.parse(
      JSON.parse(await readSecret(`cred_${credentialId}`)),
    );
  } catch (cause) {
    return err({
      code: "PROVIDER_CREDENTIAL_UNREADABLE",
      message: cause instanceof Error ? cause.message : "Could not read Granola credential.",
      statusHint: 500,
    });
  }

  const client = createGranolaTransport({
    apiKey: secret.apiKey,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  });
  const granola = new GranolaConnector({
    client,
    ...(args.synthesize ? { synthesize: args.synthesize } : {}),
  });

  const registry = args.registry ?? new ConnectorRegistry();
  registry.register("granola", granola);

  return ok({ registry, granola });
}
