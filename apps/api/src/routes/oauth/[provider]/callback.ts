// GET /oauth/:provider/callback. Completes the Google OAuth round-trip. ONE generic Fastify handler
// replacing the Stafr 365-line Next.js callback. Flow (spec step 5):
//   1. workspaceId from request.auth ONLY (F1), cross-checked against the signed state payload.
//   2. Verify state: cookie present + signature valid + query present + cookie/query byte-equality +
//      decoded.provider === provider + decoded.workspaceId === workspaceId. Any miss -> clear cookie,
//      redirect safeReturnTo with state_mismatch, write nothing.
//   3. exchangeGoogleCode -> { refreshToken, emailAddress, scopes } (no access token persisted).
//   4. Upsert Credential keyed on the composite-unique `workspaceId_label`, where
//      label = `${provider}:${emailAddress}` (e.g. "gmail:owner@example.com"). The label embeds the
//      mailbox so reconnect re-targets the same row; the key always carries workspaceId so the F1
//      tenancy backstop passes.
//   5. writeSecret(cred_<id>, { provider, refreshToken, emailAddress, scopes }). Refresh token only.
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
// sc-0 (cardinality, MVP): the intended model is ONE mailbox per (workspace, provider). The
// ProviderConnection is keyed on (workspaceId, provider) and the Credential label is
// `${provider}:${emailAddress}`, so connecting a SECOND mailbox for the same provider re-points the
// single ProviderConnection at the new credential and leaves the previous ProviderAccount /
// Credential row (and its `cred_<id>` vault secret) stale. A follow-up should reap orphaned
// ProviderAccount/Credential rows on mailbox switch (multi-mailbox-per-provider is out of MVP scope).

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type {
  PrismaClient,
  Prisma,
  ExternalProvider,
  ProviderAccountKind,
} from "@connectai/database";
import {
  exchangeGoogleCode,
  exchangeSlackCode,
  exchangeNotionCode,
  exchangeHubSpotCode,
  getOAuthConfig,
  isOAuthProvider,
  oauthStateCookieOptions,
  OAUTH_STATE_COOKIE,
  safeReturnTo,
  verifyOAuthState,
  type OAuthProvider,
} from "@connectai/connections";
import { err, ok, type AppResult } from "@connectai/result";
import { deleteSecret, writeSecret } from "@connectai/vault";
import { STATUS } from "../../../constants.js";
import { publicBase, webBase } from "../request-origin.js";
// M8-5: the single ExternalProvider -> brain ConnectorType.key mapping
// ("gmail" / "google_calendar"), shared with the health pass so the reconnect
// and the health flip resolve the SAME brain Connection row freshness reads.
import { brainConnectorKeyForProvider } from "../../../application/services/connections/health-check.js";

type ProviderParams = { provider: string };
type CallbackQuery = { code?: string; state?: string };

type CallbackStatus = "success" | "error" | "state_mismatch" | "unsupported";
type OAuthDbClient = PrismaClient | Prisma.TransactionClient;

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
  if (provider === "google-calendar") {
    return {
      externalProvider: "GOOGLE_CALENDAR",
      kind: "GOOGLE_CALENDAR",
      accountUrl: "https://calendar.google.com",
      displayName: `Google Calendar - ${emailAddress}`,
    };
  }
  return {
    externalProvider: "GMAIL",
    kind: "GMAIL_MAILBOX",
    accountUrl: "https://mail.google.com",
    displayName: `Gmail - ${emailAddress}`,
  };
}

// A normalized OAuth grant: the per-provider token exchange reduced to what the shared credential +
// vault + row creation needs. Google / Slack / Notion each plug their token-exchange in here; the
// rest of the callback is provider-neutral. Each exchange takes an injectable fetcher, so this whole
// path is testable with a mocked fetcher (the same code runs in prod and test).
type OAuthGrant = {
  credentialType: "GMAIL_OAUTH" | "SLACK_OAUTH" | "NOTION_OAUTH" | "HUBSPOT_OAUTH";
  // The plaintext payload written to the vault under cred_<id>. Provider-specific; never persisted in
  // the DB, never logged.
  vaultPayload: Record<string, unknown>;
  externalProvider: ExternalProvider;
  kind: ProviderAccountKind;
  // The stable account identity for the (connectionId, kind, externalAccountId) key: the mailbox
  // email (Google), the Slack team id, or the Notion workspace id.
  externalAccountId: string;
  accountUrl: string;
  displayName: string;
  scopes: string[];
};

function brainConnectorKeyForOAuthProvider(provider: OAuthProvider): string {
  switch (provider) {
    case "google-calendar":
      return "google_calendar";
    case "gmail":
    case "slack":
    case "notion":
    case "hubspot":
      return provider;
  }
}

async function resolveBrainConnectorType(args: {
  prisma: OAuthDbClient;
  connectorKey: string;
}): Promise<AppResult<{ id: string; key: string }>> {
  const connectorType = await args.prisma.connectorType.findUnique({
    where: { key: args.connectorKey },
    select: { id: true },
  });
  if (!connectorType) {
    return err({
      code: "CONNECTOR_TYPE_MISSING",
      message: `Connector type '${args.connectorKey}' is not seeded.`,
      statusHint: 500,
    });
  }
  return ok({ id: connectorType.id, key: args.connectorKey });
}

async function ensureBrainConnectionReady(args: {
  prisma: OAuthDbClient;
  workspaceId: string;
  connectorTypeId: string;
}): Promise<void> {
  const updated = await args.prisma.connection.updateMany({
    where: {
      workspaceId: args.workspaceId,
      connectorTypeId: args.connectorTypeId,
    },
    data: { status: "READY" },
  });

  if (updated.count === 0) {
    await args.prisma.connection.create({
      data: {
        workspaceId: args.workspaceId,
        connectorTypeId: args.connectorTypeId,
        status: "READY",
        config: {},
      },
      select: { id: true },
    });
  }
}

async function resolveGrant(
  provider: OAuthProvider,
  code: string,
  redirectUri: string,
): Promise<AppResult<OAuthGrant>> {
  if (provider === "slack") {
    const t = await exchangeSlackCode({ code, redirectUri });
    if (!t.ok) return t;
    return ok({
      credentialType: "SLACK_OAUTH",
      vaultPayload: {
        provider: "slack",
        botToken: t.data.botToken,
        ...(t.data.userToken ? { userToken: t.data.userToken } : {}),
        scopes: t.data.scopes,
      },
      externalProvider: "SLACK",
      kind: "SLACK_CHANNEL",
      externalAccountId: t.data.teamId,
      accountUrl: "https://app.slack.com",
      displayName: `Slack - ${t.data.teamName}`,
      scopes: t.data.scopes,
    });
  }
  if (provider === "notion") {
    const t = await exchangeNotionCode({ code, redirectUri });
    if (!t.ok) return t;
    return ok({
      credentialType: "NOTION_OAUTH",
      vaultPayload: {
        provider: "notion",
        accessToken: t.data.accessToken,
        ...(t.data.botId ? { botId: t.data.botId } : {}),
        scopes: [],
      },
      externalProvider: "NOTION",
      kind: "NOTION_WORKSPACE",
      externalAccountId: t.data.workspaceId,
      accountUrl: "https://www.notion.so",
      displayName: `Notion - ${t.data.workspaceName}`,
      scopes: [],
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
  // Google (gmail / google-calendar): the existing id_token-email path.
  const t = await exchangeGoogleCode({ provider, code, redirectUri });
  if (!t.ok) return t;
  const shape = providerShape(provider, t.data.emailAddress);
  return ok({
    credentialType: "GMAIL_OAUTH",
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

export function registerOAuthCallbackRoute(
  app: FastifyInstance,
  prisma: PrismaClient,
): void {
  function redirectWithStatus(
    reply: FastifyReply,
    base: string,
    returnTo: string,
    status: CallbackStatus,
    reason?: string,
  ): FastifyReply {
    const url = new URL(returnTo, base);
    url.searchParams.set("oauth", status);
    if (reason) url.searchParams.set("reason", reason);
    return reply.redirect(url.toString());
  }

  function clearStateCookie(reply: FastifyReply): void {
    reply.setCookie(OAUTH_STATE_COOKIE, "", {
      ...oauthStateCookieOptions(),
      maxAge: 0,
    });
  }

  app.route<{ Params: ProviderParams; Querystring: CallbackQuery }>({
    method: "GET",
    url: "/oauth/:provider/callback",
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
          error: { code: "unauthorized", message: "Missing or invalid auth token." },
        });
      }

      const config = getOAuthConfig(provider);
      if (!config || !isOAuthProvider(provider)) {
        clearStateCookie(reply);
        return redirectWithStatus(reply, redirectBase, "/connections", "unsupported");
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
          "state_mismatch",
        );
      }

      const returnTo = safeReturnTo(decoded.returnTo);
      const redirectUri = `${apiBase}/oauth/${provider}/callback`;
      const connectorKey = brainConnectorKeyForOAuthProvider(provider);
      const connectorType = await resolveBrainConnectorType({ prisma, connectorKey });
      if (!connectorType.ok) {
        request.log.error(
          { provider, connectorKey, code: connectorType.error.code },
          "oauth.callback connector type preflight failed",
        );
        clearStateCookie(reply);
        return redirectWithStatus(reply, redirectBase, returnTo, "error", connectorType.error.code);
      }

      const grantResult = await resolveGrant(provider, code, redirectUri);
      if (!grantResult.ok) {
        // Log the error code/message, never the token.
        request.log.error(
          { provider, code: grantResult.error.code, message: grantResult.error.message },
          "oauth.callback token exchange failed",
        );
        clearStateCookie(reply);
        return redirectWithStatus(reply, redirectBase, returnTo, "error", grantResult.error.code);
      }

      const grant = grantResult.data;
      // Aliases so the credential + row creation below stays provider-neutral. externalAccountId is
      // the mailbox email (Google), the Slack team id, the Notion workspace id, or the HubSpot hub id;
      // scopes + shape are the per-provider account shape resolved in resolveGrant.
      const emailAddress = grant.externalAccountId;
      const scopes = grant.scopes;
      const shape = {
        externalProvider: grant.externalProvider,
        kind: grant.kind,
        accountUrl: grant.accountUrl,
        displayName: grant.displayName,
      };
      const providerConnectorKey = brainConnectorKeyForProvider(shape.externalProvider);
      if (providerConnectorKey !== connectorKey) {
        request.log.error(
          { provider, connectorKey, providerConnectorKey },
          "oauth.callback connector key mismatch",
        );
        clearStateCookie(reply);
        return redirectWithStatus(reply, redirectBase, returnTo, "error", "connector_key_mismatch");
      }

      // Stable credential key (NOT a label): workspace + provider + mailbox. Reconnect re-targets the
      // same row (no UNIQUE collision, no extractEmailFromLabel coupling).
      const credentialLabel = `${provider}:${emailAddress}`;

      let credentialId: string;
      let credentialWasCreated = false;
      try {
        const existingCredential = await prisma.credential.findUnique({
          where: {
            workspaceId_label: {
              workspaceId: auth.workspaceId,
              label: credentialLabel,
            },
          },
          select: { id: true },
        });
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
        credentialWasCreated = !existingCredential;
      } catch (cause) {
        request.log.error(
          {
            message: cause instanceof Error ? cause.message : String(cause),
          },
          "oauth.callback credential upsert failed",
        );
        clearStateCookie(reply);
        return redirectWithStatus(
          reply,
          redirectBase,
          returnTo,
          "error",
          "credential_upsert_failed",
        );
      }

      // Vault write: refresh token + metadata ONLY. No access token. On failure, log loudly and
      // redirect with an error so no half-written READY connection is left pointing at a missing
      // secret.
      try {
        await writeSecret(
          `cred_${credentialId}`,
          JSON.stringify(grant.vaultPayload),
        );
      } catch (cause) {
        request.log.error(
          {
            credentialId,
            message: cause instanceof Error ? cause.message : String(cause),
          },
          "oauth.callback vault write failed",
        );
        clearStateCookie(reply);
        return redirectWithStatus(
          reply,
          redirectBase,
          returnTo,
          "error",
          "vault_write_failed",
        );
      }

      try {
        await prisma.$transaction(async (tx) => {
          // M6 RECONNECT (REQ-S2 / W3): a reconnect re-points the credential and must clear the
          // staleness flag immediately. Freshness reads the BRAIN Connection's status (joined to
          // this OAuth side by (workspaceId, provider) -> ConnectorType.key), so set the matching
          // brain Connection READY here too. If this is a fresh OAuth connect and no brain
          // Connection exists yet, create it so the generic loop sync tick can discover and ingest
          // the source.
          //
          // M8-5 / M8-2: resolve by the BRAIN ConnectorType.key ("gmail" / "google_calendar",
          // underscore for calendar), not the OAuth provider slug. brainConnectorKeyForProvider is
          // the single mapping point.
          await ensureBrainConnectionReady({
            prisma: tx,
            workspaceId: auth.workspaceId,
            connectorTypeId: connectorType.data.id,
          });

          // Upsert ProviderConnection(READY) on (workspaceId, provider).
          const connection = await tx.providerConnection.upsert({
            where: {
              workspaceId_provider: {
                workspaceId: auth.workspaceId,
                provider: shape.externalProvider,
              },
            },
            create: {
              workspaceId: auth.workspaceId,
              provider: shape.externalProvider,
              status: "READY",
              accountLabel: shape.displayName,
              accountUrl: shape.accountUrl,
              credentialId,
              metadata: { source: "oauth" },
            },
            update: {
              status: "READY",
              accountLabel: shape.displayName,
              accountUrl: shape.accountUrl,
              credentialId,
              metadata: { source: "oauth" },
            },
            select: { id: true },
          });

          // Upsert ProviderAccount(READY) on (connectionId, kind, externalAccountId).
          //
          // os-0: do NOT call prisma.providerAccount.upsert keyed on
          // `connectionId_kind_externalAccountId` here. That composite-unique carries NO
          // workspaceId, so under the F1 auth-hook ALS context the tenancy backstop
          // (isScopedToWorkspace) sees a where that does not guarantee `workspaceId === ctx` and
          // throws `Tenancy violation` AFTER the vault secret is already written, orphaning
          // `cred_<id>`. Instead split into a workspace-scoped findFirst (where carries workspaceId
          // -> passes the backstop) followed by an update-by-id (the row id is workspace-safe, the
          // composite-unique `id_workspaceId` guarantees scope) or a create (create asserts
          // `data.workspaceId === ctx`).
          const existingAccount = await tx.providerAccount.findFirst({
            where: {
              workspaceId: auth.workspaceId,
              connectionId: connection.id,
              kind: shape.kind,
              externalAccountId: emailAddress,
            },
            select: { id: true },
          });
          if (existingAccount) {
            await tx.providerAccount.update({
              where: { id_workspaceId: { id: existingAccount.id, workspaceId: auth.workspaceId } },
              data: {
                credentialId,
                status: "READY",
                displayName: shape.displayName,
                accountUrl: shape.accountUrl,
                metadata: { source: "oauth", scopes },
                lastError: null,
              },
              select: { id: true },
            });
          } else {
            await tx.providerAccount.create({
              data: {
                workspaceId: auth.workspaceId,
                connectionId: connection.id,
                credentialId,
                provider: shape.externalProvider,
                kind: shape.kind,
                status: "READY",
                externalAccountId: emailAddress,
                displayName: shape.displayName,
                accountUrl: shape.accountUrl,
                metadata: { source: "oauth", scopes },
                lastError: null,
              },
              select: { id: true },
            });
          }
        });
      } catch (cause) {
        request.log.error(
          {
            provider,
            connectorKey,
            errorName: cause instanceof Error ? cause.name : typeof cause,
          },
          "oauth.callback connection row write failed",
        );
        if (credentialWasCreated) {
          let secretDeleted = false;
          try {
            await deleteSecret(`cred_${credentialId}`);
            secretDeleted = true;
          } catch (cleanupCause) {
            request.log.error(
              {
                credentialId,
                errorName: cleanupCause instanceof Error ? cleanupCause.name : typeof cleanupCause,
              },
              "oauth.callback vault cleanup failed after connection write failure",
            );
          }
          if (secretDeleted) {
            try {
              await prisma.credential.deleteMany({
                where: { id: credentialId, workspaceId: auth.workspaceId },
              });
            } catch (cleanupCause) {
              request.log.error(
                {
                  credentialId,
                  errorName: cleanupCause instanceof Error ? cleanupCause.name : typeof cleanupCause,
                },
                "oauth.callback credential cleanup failed after connection write failure",
              );
            }
          }
        }
        clearStateCookie(reply);
        return redirectWithStatus(
          reply,
          redirectBase,
          returnTo,
          "error",
          "connection_write_failed",
        );
      }

      // Do NOT register a Gmail Pub/Sub watch (deferred). The connection is READY without it; ingest
      // polls until a later stage lands realtime watch.
      clearStateCookie(reply);
      return redirectWithStatus(reply, redirectBase, returnTo, "success");
    },
  });
}
