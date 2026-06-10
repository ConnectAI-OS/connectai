// GET /oauth/:provider/callback. Completes the provider OAuth round-trip. ONE generic Fastify
// handler replacing the Stafr 365-line Next.js callback. Flow (spec step 5):
//   1. workspaceId from request.auth ONLY (F1), cross-checked against the signed state payload.
//   2. Verify state: cookie present + signature valid + query present + cookie/query byte-equality +
//      decoded.provider === provider + decoded.workspaceId === workspaceId. Any miss -> clear cookie,
//      redirect safeReturnTo with state_mismatch, write nothing.
//   3. Resolve provider-specific grant metadata and vault payload.
//   4. Upsert Credential keyed on the composite-unique `workspaceId_label`.
//   5. writeSecret(cred_<id>, grant.vaultPayload). Tokens live only in the vault.
//   3. exchange provider code -> reduced account identity, scopes, and vault-only credential payload.
//   4. Upsert Credential keyed on the composite-unique `workspaceId_label`, where
//      label = `${provider}:${externalAccountId}` (e.g. "gmail:owner@example.com"). The label embeds
//      the account id so reconnect re-targets the same row; the key always carries workspaceId so the F1
//      tenancy backstop passes.
//   5. writeSecret(cred_<id>, provider-specific credential payload). Plaintext lives only in vault.
//   6. Upsert ProviderConnection(READY) + ProviderAccount(READY).
//   7. Clear cookie, redirect safeReturnTo with success.
// Dropped vs Stafr: workerId, label-as-key fragility, and the Gmail Pub/Sub watch (deferred).
//
// All Prisma writes go through the F1 workspace-scoped client (the ALS context set by the auth hook),
// so a cross-tenant workspaceId cannot be written. Every write here MUST carry a workspaceId-bearing
// where (or a create whose data.workspaceId === ctx), or the backstop throws under the ALS context
// (see os-0: the ProviderAccount write is a scoped findFirst + update-by-id / create, NOT an upsert
// on the workspaceId-less `connectionId_kind_externalAccountId` key).
//
// sc-0 (cardinality, MVP): the intended model is ONE connected account per (workspace, provider).
// The ProviderConnection is keyed on (workspaceId, provider) and the Credential label is
// `${provider}:${externalAccountId}`, so connecting a SECOND account for the same provider re-points
// the single ProviderConnection at the new credential and leaves the previous ProviderAccount /
// Credential row (and its `cred_<id>` vault secret) stale. A follow-up should reap orphaned
// ProviderAccount/Credential rows on account switch (multi-account-per-provider is out of MVP scope).

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PrismaClient, ExternalProvider, ProviderAccountKind } from '@connectai/database';
import {
  exchangeGoogleCode,
  exchangeSlackCode,
  exchangeNotionCode,
  exchangeCalendlyCode,
  exchangeLinearCode,
  exchangeIntercomCode,
  exchangeQuickBooksOnlineCode,
  exchangeJiraCode,
  exchangeZoomCode,
  exchangeStripeCode,
  exchangeAttioCode,
  exchangeHubSpotCode,
  exchangeGitHubCode,
  exchangeMicrosoft365Code,
  getOAuthConfig,
  isOAuthProvider,
  oauthStateCookieOptions,
  OAUTH_STATE_COOKIE,
  safeReturnTo,
  verifyOAuthState,
  type OAuthProvider,
} from '@connectai/connections';
import { ok, type AppResult } from '@connectai/result';
import { writeSecret } from '@connectai/vault';
import { STATUS } from '../../../constants.js';
import { publicBase, webBase } from '../request-origin.js';
// M8-5: the single ExternalProvider -> brain ConnectorType.key mapping
// ("gmail" / "google_calendar"), shared with the health pass so the reconnect
// and the health flip resolve the SAME brain Connection row freshness reads.
import { brainConnectorKeyForProvider } from '../../../application/services/connections/health-check.js';
import { enqueueColdStartSync } from '../../../application/services/connections/enqueue-cold-start-sync.js';

type ProviderParams = { provider: string };
type CallbackQuery = { code?: string; state?: string; realmId?: string };

type CallbackStatus = 'success' | 'error' | 'state_mismatch' | 'unsupported';

// Map an OAuth provider key to its ExternalProvider enum + ProviderAccountKind + display shape.
function providerShape(
  provider: OAuthProvider,
  emailAddress: string,
): {
  externalProvider: ExternalProvider;
  kind: ProviderAccountKind;
  accountUrl: string;
  displayName: string;
} {
  if (provider === 'google-calendar') {
    return {
      externalProvider: 'GOOGLE_CALENDAR',
      kind: 'GOOGLE_CALENDAR',
      accountUrl: 'https://calendar.google.com',
      displayName: `Google Calendar - ${emailAddress}`,
    };
  }
  return {
    externalProvider: 'GMAIL',
    kind: 'GMAIL_MAILBOX',
    accountUrl: 'https://mail.google.com',
    displayName: `Gmail - ${emailAddress}`,
  };
}

// A normalized OAuth grant: the per-provider token exchange reduced to what the shared credential +
// vault + row creation needs. Each exchange takes an injectable fetcher, so this whole path is
// testable with a mocked fetcher (the same code runs in prod and test).
type OAuthGrant = {
  credentialType: "GMAIL_OAUTH" | "SLACK_OAUTH" | "NOTION_OAUTH" | "CALENDLY_OAUTH" | "LINEAR_OAUTH" | "INTERCOM_OAUTH" | "QUICKBOOKS_ONLINE_OAUTH" | "JIRA_OAUTH" | "ZOOM_OAUTH" | "STRIPE_OAUTH" | "ATTIO_OAUTH" | "HUBSPOT_OAUTH" | "GITHUB_OAUTH" | "MICROSOFT_365_OAUTH";
  // The plaintext payload written to the vault under cred_<id>. Provider-specific; never persisted in
  // the DB, never logged.
  vaultPayload: Record<string, unknown>;
  externalProvider: ExternalProvider;
  kind: ProviderAccountKind;
  // The stable account identity for the (connectionId, kind, externalAccountId) key.
  // The stable account identity for the (connectionId, kind, externalAccountId) key: the mailbox
  // email (Google), Slack team id, Notion workspace id, or Linear organization id.
  externalAccountId: string;
  accountUrl: string;
  displayName: string;
  scopes: string[];
};

async function resolveGrant(
  provider: OAuthProvider,
  code: string,
  redirectUri: string,
  realmId?: string,
): Promise<AppResult<OAuthGrant>> {
  if (provider === 'slack') {
    const t = await exchangeSlackCode({ code, redirectUri });
    if (!t.ok) return t;
    return ok({
      credentialType: 'SLACK_OAUTH',
      vaultPayload: {
        provider: 'slack',
        botToken: t.data.botToken,
        ...(t.data.userToken ? { userToken: t.data.userToken } : {}),
        scopes: t.data.scopes,
      },
      externalProvider: 'SLACK',
      kind: 'SLACK_CHANNEL',
      externalAccountId: t.data.teamId,
      accountUrl: 'https://app.slack.com',
      displayName: `Slack - ${t.data.teamName}`,
      scopes: t.data.scopes,
    });
  }
  if (provider === 'notion') {
    const t = await exchangeNotionCode({ code, redirectUri });
    if (!t.ok) return t;
    return ok({
      credentialType: 'NOTION_OAUTH',
      vaultPayload: {
        provider: 'notion',
        accessToken: t.data.accessToken,
        ...(t.data.botId ? { botId: t.data.botId } : {}),
        scopes: [],
      },
      externalProvider: 'NOTION',
      kind: 'NOTION_WORKSPACE',
      externalAccountId: t.data.workspaceId,
      accountUrl: 'https://www.notion.so',
      displayName: `Notion - ${t.data.workspaceName}`,
      scopes: [],
    });
  }
  if (provider === "calendly") {
    const t = await exchangeCalendlyCode({ code, redirectUri });
    if (!t.ok) return t;
    return ok({
      credentialType: "CALENDLY_OAUTH",
      vaultPayload: {
        provider: "calendly",
        accessToken: t.data.accessToken,
        ...(t.data.refreshToken ? { refreshToken: t.data.refreshToken } : {}),
        expiresAt: t.data.expiresAt,
        userUri: t.data.userUri,
        ...(t.data.organizationUri ? { organizationUri: t.data.organizationUri } : {}),
        scopes: t.data.scopes,
      },
      externalProvider: "CALENDLY",
      kind: "CALENDLY_USER",
      externalAccountId: t.data.userUri,
      accountUrl: "https://calendly.com",
      displayName: "Calendly",
      scopes: t.data.scopes,
    });
  }
  if (provider === "linear") {
    const t = await exchangeLinearCode({ code, redirectUri });
    if (!t.ok) return t;
    return ok({
      credentialType: "LINEAR_OAUTH",
      vaultPayload: {
        provider: "linear",
        accessToken: t.data.accessToken,
        refreshToken: t.data.refreshToken,
        expiresAt: t.data.expiresAt,
        scopes: t.data.scopes,
        organizationId: t.data.organizationId,
        ...(t.data.organizationUrlKey ? { organizationUrlKey: t.data.organizationUrlKey } : {}),
      },
      externalProvider: "LINEAR",
      kind: "LINEAR_WORKSPACE",
      externalAccountId: t.data.organizationId,
      accountUrl: t.data.organizationUrlKey
        ? `https://linear.app/${encodeURIComponent(t.data.organizationUrlKey)}`
        : "https://linear.app",
      displayName: "Linear",
      scopes: t.data.scopes,
    });
  }
  if (provider === "intercom") {
    const t = await exchangeIntercomCode({ code, redirectUri });
    if (!t.ok) return t;
    return ok({
      credentialType: "INTERCOM_OAUTH",
      vaultPayload: {
        provider: "intercom",
        accessToken: t.data.accessToken,
        scopes: t.data.scopes,
        ...(t.data.region ? { region: t.data.region } : {}),
      },
      externalProvider: "INTERCOM",
      kind: "INTERCOM_WORKSPACE",
      externalAccountId: t.data.workspaceId,
      accountUrl: "https://app.intercom.com",
      displayName: `Intercom - ${t.data.workspaceId}`,
      scopes: t.data.scopes,
    });
  }
  if (provider === "quickbooks-online") {
    const t = await exchangeQuickBooksOnlineCode({ code, redirectUri, realmId });
    if (!t.ok) return t;
    return ok({
      credentialType: "QUICKBOOKS_ONLINE_OAUTH",
      vaultPayload: {
        provider: "quickbooks-online",
        refreshToken: t.data.refreshToken,
        realmId: t.data.realmId,
        scopes: t.data.scopes,
        ...(t.data.xRefreshTokenExpiresAt
          ? { xRefreshTokenExpiresAt: t.data.xRefreshTokenExpiresAt }
          : {}),
      },
      externalProvider: "QUICKBOOKS_ONLINE",
      kind: "QUICKBOOKS_ONLINE_COMPANY",
      externalAccountId: t.data.realmId,
      accountUrl: "https://app.qbo.intuit.com",
      displayName: `QuickBooks Online - ${t.data.realmId}`,
      scopes: t.data.scopes,
    });
  }
  if (provider === "jira") {
    const t = await exchangeJiraCode({ code, redirectUri });
    if (!t.ok) return t;
    return ok({
      credentialType: "JIRA_OAUTH",
      vaultPayload: {
        provider: "jira",
        refreshToken: t.data.refreshToken,
        cloudId: t.data.cloudId,
        ...(t.data.siteUrl ? { siteUrl: t.data.siteUrl } : {}),
        scopes: t.data.scopes,
      },
      externalProvider: "JIRA",
      kind: "JIRA_SITE",
      externalAccountId: t.data.cloudId,
      accountUrl: t.data.siteUrl ?? "https://www.atlassian.com/software/jira",
      displayName: "Jira Cloud site",
      scopes: t.data.scopes,
    });
  }
  if (provider === "zoom") {
    const t = await exchangeZoomCode({ code, redirectUri });
    if (!t.ok) return t;
    return ok({
      credentialType: "ZOOM_OAUTH",
      vaultPayload: {
        provider: "zoom",
        refreshToken: t.data.refreshToken,
        userId: t.data.userId,
        ...(t.data.accountId ? { accountId: t.data.accountId } : {}),
        scopes: t.data.scopes,
      },
      externalProvider: "ZOOM",
      kind: "ZOOM_USER",
      externalAccountId: t.data.userId,
      accountUrl: "https://zoom.us/profile",
      displayName: "Zoom account",
      scopes: t.data.scopes,
    });
  }
  if (provider === "stripe") {
    const t = await exchangeStripeCode({ code, redirectUri });
    if (!t.ok) return t;
    return ok({
      credentialType: "STRIPE_OAUTH",
      vaultPayload: {
        provider: "stripe",
        accessToken: t.data.accessToken,
        refreshToken: t.data.refreshToken,
        stripeAccountId: t.data.stripeAccountId,
        livemode: t.data.livemode,
        scopes: t.data.scopes,
      },
      externalProvider: "STRIPE",
      kind: "STRIPE_ACCOUNT",
      externalAccountId: t.data.stripeAccountId,
      accountUrl: `https://dashboard.stripe.com/${t.data.livemode ? "" : "test/"}settings/user`,
      displayName: `Stripe - ${t.data.stripeAccountId}`,
      scopes: t.data.scopes,
    });
  }
  if (provider === "attio") {
    const t = await exchangeAttioCode({ code, redirectUri });
    if (!t.ok) return t;
    return ok({
      credentialType: "ATTIO_OAUTH",
      vaultPayload: {
        provider: "attio",
        accessToken: t.data.accessToken,
        workspaceId: t.data.workspaceId,
        scopes: t.data.scopes,
      },
      externalProvider: "ATTIO",
      kind: "ATTIO_WORKSPACE",
      externalAccountId: t.data.workspaceId,
      accountUrl: "https://app.attio.com",
      displayName: "Attio workspace",
      scopes: t.data.scopes,
    });
  }
  if (provider === "hubspot") {
    const t = await exchangeHubSpotCode({ code, redirectUri });
    if (!t.ok) return t;
    return ok({
      credentialType: "HUBSPOT_OAUTH",
      vaultPayload: {
        provider: "hubspot",
        refreshToken: t.data.refreshToken,
        hubId: t.data.hubId,
        scopes: t.data.scopes,
      },
      externalProvider: "HUBSPOT",
      kind: "HUBSPOT_CRM",
      externalAccountId: t.data.hubId,
      accountUrl: `https://app.hubspot.com/contacts/${encodeURIComponent(t.data.hubId)}`,
      displayName: "HubSpot CRM",
      scopes: t.data.scopes,
    });
  }
  // Discord is intentionally NOT handled here: it is a bot-token API connector (Discord user OAuth
  // cannot read channel message history over REST). It onboards via POST /connections/discord, not the
  // OAuth callback. See apps/api/src/application/services/connections/connect-discord.ts.
  if (provider === "github") {
    const t = await exchangeGitHubCode({ code, redirectUri });
    if (!t.ok) return t;
    return ok({
      credentialType: "GITHUB_OAUTH",
      vaultPayload: {
        provider: "github",
        accessToken: t.data.accessToken,
        userId: t.data.userId,
        login: t.data.login,
        scopes: t.data.scopes,
      },
      externalProvider: "GITHUB",
      kind: "GITHUB_USER",
      externalAccountId: t.data.userId,
      accountUrl: t.data.accountUrl,
      displayName: `GitHub - ${t.data.displayName}`,
      scopes: t.data.scopes,
    });
  }
  if (provider === "microsoft-365") {
    const t = await exchangeMicrosoft365Code({ code, redirectUri });
    if (!t.ok) return t;
    return ok({
      credentialType: "MICROSOFT_365_OAUTH",
      vaultPayload: {
        provider: "microsoft-365",
        refreshToken: t.data.refreshToken,
        expiresAt: t.data.expiresAt,
        scopes: t.data.scopes,
      },
      externalProvider: "MICROSOFT_365",
      kind: "MICROSOFT_365_USER",
      externalAccountId: t.data.userId,
      accountUrl: "https://www.microsoft365.com",
      displayName: `Microsoft 365 - ${t.data.displayName}`,
      scopes: t.data.scopes,
    });
  }
  // Google (gmail / google-calendar): the existing id_token-email path.
  const t = await exchangeGoogleCode({ provider, code, redirectUri });
  if (!t.ok) return t;
  const shape = providerShape(provider, t.data.emailAddress);
  return ok({
    credentialType: 'GMAIL_OAUTH',
    vaultPayload: {
      provider,
      refreshToken: t.data.refreshToken,
      emailAddress: t.data.emailAddress,
      scopes: t.data.scopes,
    },
    externalProvider: shape.externalProvider,
    kind: shape.kind,
    externalAccountId: t.data.emailAddress,
    accountUrl: shape.accountUrl,
    displayName: shape.displayName,
    scopes: t.data.scopes,
  });
}

export function registerOAuthCallbackRoute(app: FastifyInstance, prisma: PrismaClient): void {
  function redirectWithStatus(
    reply: FastifyReply,
    base: string,
    returnTo: string,
    status: CallbackStatus,
    provider?: string,
    reason?: string,
  ): FastifyReply {
    const url = new URL(returnTo, base);
    url.searchParams.set('oauth', status);
    if (provider) url.searchParams.set('provider', provider);
    if (reason) url.searchParams.set('reason', reason);
    return reply.redirect(url.toString());
  }

  function clearStateCookie(reply: FastifyReply): void {
    reply.setCookie(OAUTH_STATE_COOKIE, '', {
      ...oauthStateCookieOptions(),
      maxAge: 0,
    });
  }

  app.route<{ Params: ProviderParams; Querystring: CallbackQuery }>({
    method: 'GET',
    url: '/oauth/:provider/callback',
    config: { authRequired: true },
    handler: async (
      request: FastifyRequest<{
        Params: ProviderParams;
        Querystring: CallbackQuery;
      }>,
      reply: FastifyReply,
    ) => {
      // publicBase (the api origin) is the base for the token-exchange redirect_uri ONLY: it must
      // byte-match the value registered in the Google console. The FINAL browser redirect resolves
      // the validated safe returnTo PATH against the configured WEB ORIGIN (the SPA, a different
      // origin), so the founder lands back on the SPA, not on a 404 at the api. safeReturnTo still
      // guarantees a same-origin path (no open redirect); only the base differs.
      const apiBase = publicBase(request);
      const redirectBase = webBase();
      const { provider } = request.params;

      const auth = request.auth;
      if (!auth) {
        return reply.code(STATUS.unauthorized).send({
          ok: false,
          error: { code: 'unauthorized', message: 'Missing or invalid auth token.' },
        });
      }

      const config = getOAuthConfig(provider);
      if (!config || !isOAuthProvider(provider)) {
        clearStateCookie(reply);
        return redirectWithStatus(reply, redirectBase, '/connections', 'unsupported', provider);
      }

      const code = request.query.code;
      const queryState = request.query.state;
      const cookieState = request.cookies?.[OAUTH_STATE_COOKIE];
      const decoded = verifyOAuthState(cookieState);

      // Both signature + cookie/query byte-equality must check out, AND the decoded provider +
      // workspace must match the request. Without byte-equality, a forged callback could reuse a
      // stolen cookie; without the workspace check, a cross-tenant round-trip could write to the
      // wrong workspace.
      if (
        !code ||
        !decoded ||
        !queryState ||
        queryState !== cookieState ||
        decoded.provider !== provider ||
        decoded.workspaceId !== auth.workspaceId
      ) {
        clearStateCookie(reply);
        // Route returnTo through safeReturnTo on every path (the authorize route already sanitized
        // it before signing, but this removes the non-local invariant).
        return redirectWithStatus(
          reply,
          redirectBase,
          safeReturnTo(decoded?.returnTo),
          'state_mismatch',
          provider,
        );
      }

      const returnTo = safeReturnTo(decoded.returnTo);
      const redirectUri = `${apiBase}/oauth/${provider}/callback`;

      const grantResult = await resolveGrant(provider, code, redirectUri, request.query.realmId);
      if (!grantResult.ok) {
        // Log the error code/message, never the token.
        request.log.error(
          { provider, code: grantResult.error.code, message: grantResult.error.message },
          'oauth.callback token exchange failed',
        );
        clearStateCookie(reply);
        return redirectWithStatus(
          reply,
          redirectBase,
          returnTo,
          'error',
          provider,
          grantResult.error.code,
        );
      }

      const grant = grantResult.data;
      // Aliases so the credential + row creation below stays provider-neutral. scopes + shape are the
      // per-provider account shape resolved in resolveGrant.
      // externalAccountId is the mailbox email (Google), the Slack team id, the Notion workspace id,
      // a connector account id, etc; scopes + shape are the per-provider account shape resolved in
      // resolveGrant.
      const externalAccountId = grant.externalAccountId;
      const scopes = grant.scopes;
      const shape = {
        externalProvider: grant.externalProvider,
        kind: grant.kind,
        accountUrl: grant.accountUrl,
        displayName: grant.displayName,
      };

      // Stable credential key (NOT a display label): workspace + provider + account id. Reconnect
      // re-targets the same row (no UNIQUE collision, no extractEmailFromLabel coupling).
      const credentialLabel = `${provider}:${externalAccountId}`;

      let credentialId: string;
      try {
        const cred = await prisma.credential.upsert({
          where: {
            workspaceId_label: {
              workspaceId: auth.workspaceId,
              label: credentialLabel,
            },
          },
          create: {
            workspaceId: auth.workspaceId,
            type: grant.credentialType,
            label: credentialLabel,
          },
          update: { type: grant.credentialType },
          select: { id: true },
        });
        credentialId = cred.id;
      } catch (cause) {
        request.log.error(
          {
            message: cause instanceof Error ? cause.message : String(cause),
          },
          'oauth.callback credential upsert failed',
        );
        clearStateCookie(reply);
        return redirectWithStatus(
          reply,
          redirectBase,
          returnTo,
          'error',
          provider,
          'credential_upsert_failed',
        );
      }

      // Vault write: provider token payload + metadata ONLY. On failure, log loudly and redirect with
      // an error so no half-written READY connection is left pointing at a missing secret.
      // Vault write: provider credential plaintext lives only under cred_<id>. On failure, log
      // loudly and redirect with an error so no half-written READY connection points at a missing
      // secret.
      try {
        await writeSecret(`cred_${credentialId}`, JSON.stringify(grant.vaultPayload));
      } catch (cause) {
        request.log.error(
          {
            credentialId,
            message: cause instanceof Error ? cause.message : String(cause),
          },
          'oauth.callback vault write failed',
        );
        clearStateCookie(reply);
        return redirectWithStatus(
          reply,
          redirectBase,
          returnTo,
          'error',
          provider,
          'vault_write_failed',
        );
      }

      // Upsert ProviderConnection(READY) on (workspaceId, provider).
      const connection = await prisma.providerConnection.upsert({
        where: {
          workspaceId_provider: {
            workspaceId: auth.workspaceId,
            provider: shape.externalProvider,
          },
        },
        create: {
          workspaceId: auth.workspaceId,
          provider: shape.externalProvider,
          status: 'READY',
          accountLabel: shape.displayName,
          accountUrl: shape.accountUrl,
          credentialId,
          metadata: { source: 'oauth' },
        },
        update: {
          status: 'READY',
          accountLabel: shape.displayName,
          accountUrl: shape.accountUrl,
          credentialId,
          metadata: { source: 'oauth' },
        },
        select: { id: true },
      });

      // Upsert ProviderAccount(READY) on (connectionId, kind, externalAccountId).
      //
      // os-0: do NOT call prisma.providerAccount.upsert keyed on
      // `connectionId_kind_externalAccountId` here. That composite-unique carries NO workspaceId,
      // so under the F1 auth-hook ALS context the tenancy backstop (isScopedToWorkspace) sees a
      // where that does not guarantee `workspaceId === ctx` and throws `Tenancy violation` AFTER
      // the vault secret is already written, orphaning `cred_<id>`. Instead split into a
      // workspace-scoped findFirst (where carries workspaceId -> passes the backstop) followed by
      // an update-by-id (the row id is workspace-safe, the composite-unique `id_workspaceId`
      // guarantees scope) or a create (create asserts `data.workspaceId === ctx`).
      const existingAccount = await prisma.providerAccount.findFirst({
        where: {
          workspaceId: auth.workspaceId,
          connectionId: connection.id,
          kind: shape.kind,
          externalAccountId,
        },
        select: { id: true },
      });
      if (existingAccount) {
        await prisma.providerAccount.update({
          where: { id_workspaceId: { id: existingAccount.id, workspaceId: auth.workspaceId } },
          data: {
            credentialId,
            status: 'READY',
            displayName: shape.displayName,
            accountUrl: shape.accountUrl,
            metadata: { source: 'oauth', scopes },
            lastError: null,
          },
          select: { id: true },
        });
      } else {
        await prisma.providerAccount.create({
          data: {
            workspaceId: auth.workspaceId,
            connectionId: connection.id,
            credentialId,
            provider: shape.externalProvider,
            kind: shape.kind,
            status: "READY",
            externalAccountId,
            displayName: shape.displayName,
            accountUrl: shape.accountUrl,
            metadata: { source: 'oauth', scopes },
            lastError: null,
          },
          select: { id: true },
        });
      }

      // M6 RECONNECT (REQ-S2 / W3): a reconnect re-points the credential and must
      // clear the staleness flag immediately. Freshness reads the BRAIN Connection's
      // status (joined to this OAuth side by (workspaceId, provider) -> the
      // ConnectorType.key, the connector id). So flip the matching brain Connection(s)
      // back to READY here too: a prior failed health pass set them ACTION_REQUIRED,
      // and a successful reconnect means the source is live again, so the next
      // /query is no longer flagged stale (it does not have to wait for the next
      // scheduled health pass).
      //
      // M8-5 / M8-2: resolve the brain Connection by its BRAIN ConnectorType.key
      // ("gmail" / "google_calendar", UNDERSCORE for calendar), the key the
      // ingest path + the lean seed write and the key loadFreshness joins on. The
      // OAuth provider slug is "gmail" / "google-calendar" (HYPHEN), so using it
      // verbatim left the calendar brain Connection unmatched and a reconnect did
      // not clear the calendar stale flag (the divergence the health pass also
      // hit). brainConnectorKeyForProvider is the single mapping point. The
      // ingest scheduler (sync.tick) scans brain Connection rows for due work, so a
      // first-time OAuth connect must CREATE the brain Connection (mirroring
      // connect-granola.ts), not merely updateMany: a workspace without a brain
      // Connection row yet would otherwise never be picked up for sync (the demo
      // seed masked this locally; real signups in prod hit it). A reconnect updates
      // the existing row back to READY.
      const connectorKey = brainConnectorKeyForProvider(shape.externalProvider);
      const connectorType = await prisma.connectorType.findUnique({
        where: { key: connectorKey },
        select: { id: true },
      });
      let brainConnectionId: string | null = null;
      if (connectorType) {
        // updateMany (not update-by-id): the tenant guard (SR-2 default-deny) requires the
        // where to scope every matched row to the active workspace, which a bare unique-id
        // where cannot. No row means no brain Connection exists yet -> create one.
        const existingBrainConnection = await prisma.connection.findFirst({
          where: { workspaceId: auth.workspaceId, connectorTypeId: connectorType.id },
          select: { id: true },
        });
        if (existingBrainConnection) {
          await prisma.connection.updateMany({
            where: {
              workspaceId: auth.workspaceId,
              connectorTypeId: connectorType.id,
            },
            data: { status: "READY" },
          });
          brainConnectionId = existingBrainConnection.id;
        } else {
          const createdBrainConnection = await prisma.connection.create({
            data: {
              workspaceId: auth.workspaceId,
              connectorTypeId: connectorType.id,
              status: "READY",
              config: {},
            },
            select: { id: true },
          });
          brainConnectionId = createdBrainConnection.id;
        }
      } else {
        // A missing ConnectorType row is NOT benign: the OAuth side is now READY but no brain Connection
        // exists, so the ingest scheduler never picks the source up and it silently never syncs (the owner
        // sees "connected" but every query grounds nothing). This means the ConnectorType catalog was not
        // seeded for this environment (run `db:seed:catalog`; prod boot now does this automatically). Log
        // loudly so the dead-connection state is diagnosable instead of silent.
        request.log.error(
          { provider, connectorKey, workspaceId: auth.workspaceId },
          "no ConnectorType row for connector key: brain Connection NOT created and this source will NOT sync (seed the connector catalog)",
        );
      }

      if (brainConnectionId) {
        const enqueued = await enqueueColdStartSync({
          workspaceId: auth.workspaceId,
          connectionId: brainConnectionId,
          logger: request.log,
        });
        if (!enqueued.ok) {
          request.log.error(
            {
              provider,
              connectionId: brainConnectionId,
              code: enqueued.error.code,
              message: enqueued.error.message,
            },
            "connection cold-start enqueue failed",
          );
        }
      }

      // Do NOT register a Gmail Pub/Sub watch (deferred). The connection is READY without it; ingest
      // polls until a later stage lands realtime watch.
      clearStateCookie(reply);
      return redirectWithStatus(reply, redirectBase, returnTo, 'success', provider);
    },
  });
}
