// Live Calendly connector factory: the OAuth-token analogue of buildSlackConnector and
// buildNotionConnector. Resolves a READY CALENDLY ProviderAccount, reads the access token from the
// vault by `cred_<id>`, wires the transport, and registers the connector under 'calendly'.
//
// PRIVACY (database rules section 5): the access token and refresh token are read from the vault only,
// never from the DB, and never logged. The DB row holds only the vault credential reference and
// non-sensitive metadata.

import { z } from "zod";
import { err, ok, type AppResult } from "@connectai/result";
import { prisma } from "@connectai/database";
import { readSecret, writeSecret } from "@connectai/vault";
import { ConnectorRegistry, type Connector } from "@connectai/connectors-core";
import {
  CalendlyConnector,
  CALENDLY_CONNECTOR_SCOPES,
  type CalendlySynthesize,
} from "../calendly-connector.js";
import { normalizeGrantedScopes } from "../connector-helpers.js";
import { createCalendlyTransport, type CalendlyTransportOptions } from "./transport.js";
import { refreshCalendlyAccessToken } from "../../oauth/refresh.js";

const REFRESH_SKEW_MS = 60_000;

// The vault credential payload for a Calendly account. OAuth writes accessToken + refreshToken +
// user/organization URI metadata; a future internal PAT path can use the same accessToken field.
// `passthrough` tolerates provider response metadata without failing the parse.
const CalendlyCredentialSecretSchema = z
  .object({
    provider: z.literal("calendly").optional(),
    accessToken: z.string().min(1),
    refreshToken: z.string().optional(),
    expiresAt: z.string().optional(),
    scopes: z.union([z.string(), z.array(z.string())]).optional(),
    userUri: z.string().optional(),
    organizationUri: z.string().optional(),
  })
  .passthrough();

export type BuildCalendlyConnectorResult = {
  registry: ConnectorRegistry;
  calendly: Connector;
};

function isExpired(expiresAt: string | undefined): boolean {
  if (!expiresAt) return false;
  const time = new Date(expiresAt).getTime();
  return Number.isFinite(time) && time <= Date.now() + REFRESH_SKEW_MS;
}

export async function buildCalendlyConnector(args: {
  workspaceId: string;
  providerAccountId: string;
  registry?: ConnectorRegistry;
  fetcher?: typeof fetch;
  // Optional override for the event+invitee raw->derived synthesizer. When omitted,
  // CalendlyConnector uses its body-free default. The live ingest path can inject a local-model
  // synthesizer later without coupling this package to @connectai/inference.
  synthesize?: CalendlySynthesize;
}): Promise<AppResult<BuildCalendlyConnectorResult>> {
  const account = await prisma.providerAccount.findFirst({
    where: {
      id: args.providerAccountId,
      workspaceId: args.workspaceId,
      provider: "CALENDLY",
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
      message: "Calendly account was not found.",
      statusHint: 404,
    });
  }
  if (account.status !== "READY") {
    return err({
      code: "PROVIDER_ACCOUNT_NOT_READY",
      message: "Calendly account needs to be reconnected.",
      statusHint: 412,
    });
  }
  const credentialId = account.credentialId ?? account.connection.credentialId;
  if (!credentialId) {
    return err({
      code: "PROVIDER_CREDENTIAL_MISSING",
      message: "Calendly account has no credential.",
      statusHint: 412,
    });
  }

  let secret: z.infer<typeof CalendlyCredentialSecretSchema>;
  try {
    secret = CalendlyCredentialSecretSchema.parse(
      JSON.parse(await readSecret(`cred_${credentialId}`)),
    );
  } catch (cause) {
    return err({
      code: "PROVIDER_CREDENTIAL_UNREADABLE",
      message: cause instanceof Error ? cause.message : "Could not read Calendly credential.",
      statusHint: 500,
    });
  }

  const transportOptions: CalendlyTransportOptions = {};
  if (secret.userUri) transportOptions.userUri = secret.userUri;
  if (secret.organizationUri) transportOptions.organizationUri = secret.organizationUri;

  let accessToken = secret.accessToken;
  let grantedScopes = normalizeGrantedScopes(secret.scopes, CALENDLY_CONNECTOR_SCOPES);
  if (isExpired(secret.expiresAt)) {
    if (!secret.refreshToken) {
      return err({
        code: "PROVIDER_CREDENTIAL_UNREADABLE",
        message: "Calendly OAuth credential is expired and missing refreshToken.",
        statusHint: 500,
      });
    }
    const refreshed = await refreshCalendlyAccessToken({
      refreshToken: secret.refreshToken,
      ...(args.fetcher ? { fetcher: args.fetcher } : {}),
    });
    if (!refreshed.ok) return refreshed;

    accessToken = refreshed.data.accessToken;
    grantedScopes = normalizeGrantedScopes(
      refreshed.data.scopes.length > 0 ? refreshed.data.scopes : secret.scopes,
      CALENDLY_CONNECTOR_SCOPES,
    );
    secret = {
      ...secret,
      provider: "calendly",
      accessToken: refreshed.data.accessToken,
      refreshToken: refreshed.data.refreshToken,
      expiresAt: refreshed.data.expiresAt,
      scopes: grantedScopes,
    };
    try {
      await writeSecret(`cred_${credentialId}`, JSON.stringify(secret));
    } catch (cause) {
      return err({
        code: "PROVIDER_CREDENTIAL_WRITE_FAILED",
        message: cause instanceof Error ? cause.message : "Could not update Calendly credential.",
        statusHint: 500,
      });
    }
  }

  const client = createCalendlyTransport({
    token: accessToken,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
    options: transportOptions,
  });
  const calendly = new CalendlyConnector({
    client,
    grantedScopes,
    ...(args.synthesize ? { synthesize: args.synthesize } : {}),
  });

  const registry = args.registry ?? new ConnectorRegistry();
  registry.register("calendly", calendly);

  return ok({ registry, calendly });
}
