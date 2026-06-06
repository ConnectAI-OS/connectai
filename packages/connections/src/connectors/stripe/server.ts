// Live Stripe connector factory. Resolves a READY STRIPE ProviderAccount, reads
// its Stripe Apps OAuth access token from the vault by `cred_<id>`, wires the
// transport, and registers the connector under 'stripe'.
//
// PRIVACY (database rules section 5): OAuth tokens are read from the vault only,
// never from the DB, and are never logged. The DB row holds only the vault
// credential reference plus non-sensitive metadata.

import { z } from 'zod';
import { err, ok, type AppResult } from '@connectai/result';
import { prisma } from '@connectai/database';
import { readSecret } from '@connectai/vault';
import { ConnectorRegistry, type Connector } from '@connectai/connectors-core';
import {
  StripeConnector,
  STRIPE_REQUIRED_PERMISSIONS,
  type StripeSynthesize,
} from '../stripe-connector.js';
import { createStripeTransport, type StripeTransportOptions } from './transport.js';
import { normalizeGrantedScopes } from '../connector-helpers.js';

const StripeCredentialSecretSchema = z
  .object({
    provider: z.literal('stripe').optional(),
    accessToken: z.string().min(1),
    refreshToken: z.string().min(1).optional(),
    stripeAccountId: z.string().min(1),
    livemode: z.boolean().optional(),
    scopes: z.union([z.string(), z.array(z.string())]).optional(),
  })
  .passthrough();

const StripeConnectionConfigSchema = z
  .object({
    stripe: z
      .object({
        pageLimit: z.number().int().positive().max(100).optional(),
        includeSecondaryObjects: z.boolean().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export type BuildStripeConnectorResult = {
  registry: ConnectorRegistry;
  stripe: Connector;
};

function factoryError(code: string, message: string, statusHint = 400): AppResult<never> {
  return err({ code, message, statusHint });
}

export async function buildStripeConnector(args: {
  workspaceId: string;
  providerAccountId: string;
  registry?: ConnectorRegistry;
  fetcher?: typeof fetch;
  synthesize?: StripeSynthesize;
}): Promise<AppResult<BuildStripeConnectorResult>> {
  const account = await prisma.providerAccount.findFirst({
    where: {
      id: args.providerAccountId,
      workspaceId: args.workspaceId,
      provider: 'STRIPE',
    },
    select: {
      id: true,
      status: true,
      credentialId: true,
      connection: { select: { credentialId: true, metadata: true } },
    },
  });
  if (!account) {
    return factoryError('PROVIDER_ACCOUNT_NOT_FOUND', 'Stripe account was not found.', 404);
  }
  if (account.status !== 'READY') {
    return factoryError(
      'PROVIDER_ACCOUNT_NOT_READY',
      'Stripe account needs to be reconnected.',
      412,
    );
  }
  const credentialId = account.credentialId ?? account.connection.credentialId;
  if (!credentialId) {
    return factoryError('PROVIDER_CREDENTIAL_MISSING', 'Stripe account has no credential.', 412);
  }

  let secret: z.infer<typeof StripeCredentialSecretSchema>;
  try {
    secret = StripeCredentialSecretSchema.parse(
      JSON.parse(await readSecret(`cred_${credentialId}`)),
    );
  } catch (cause) {
    return factoryError(
      'PROVIDER_CREDENTIAL_UNREADABLE',
      cause instanceof Error ? cause.message : 'Could not read Stripe credential.',
      500,
    );
  }

  const parsedConfig = StripeConnectionConfigSchema.safeParse(account.connection.metadata ?? {});
  const transportOptions: StripeTransportOptions = {};
  if (parsedConfig.success) {
    const pageLimit = parsedConfig.data.stripe?.pageLimit;
    const includeSecondaryObjects = parsedConfig.data.stripe?.includeSecondaryObjects;
    if (pageLimit) transportOptions.pageLimit = pageLimit;
    if (includeSecondaryObjects !== undefined) {
      transportOptions.includeSecondaryObjects = includeSecondaryObjects;
    }
  }

  const client = createStripeTransport({
    accessToken: secret.accessToken,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
    options: transportOptions,
  });
  const stripe = new StripeConnector({
    client,
    scopes: normalizeGrantedScopes(secret.scopes, STRIPE_REQUIRED_PERMISSIONS),
    ...(args.synthesize ? { synthesize: args.synthesize } : {}),
  });

  const registry = args.registry ?? new ConnectorRegistry();
  registry.register('stripe', stripe);

  return ok({ registry, stripe });
}
