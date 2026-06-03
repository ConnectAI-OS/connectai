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
  ExternalProvider,
  ProviderAccountKind,
} from "@cobrain/database";
import {
  exchangeGoogleCode,
  getOAuthConfig,
  isOAuthProvider,
  oauthStateCookieOptions,
  OAUTH_STATE_COOKIE,
  safeReturnTo,
  verifyOAuthState,
  type OAuthProvider,
} from "@cobrain/connections";
import { writeSecret } from "@cobrain/vault";
import { STATUS } from "../../../constants.js";
import { publicBase, webBase } from "../request-origin.js";
// M8-5: the single ExternalProvider -> brain ConnectorType.key mapping
// ("gmail" / "google_calendar"), shared with the health pass so the reconnect
// and the health flip resolve the SAME brain Connection row freshness reads.
import { brainConnectorKeyForProvider } from "../../../application/services/connections/health-check.js";

type ProviderParams = { provider: string };
type CallbackQuery = { code?: string; state?: string };

type CallbackStatus = "success" | "error" | "state_mismatch" | "unsupported";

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

      const tokens = await exchangeGoogleCode({
        provider,
        code,
        redirectUri,
      });
      if (!tokens.ok) {
        // Log the error code/message, never the token.
        request.log.error(
          { provider, code: tokens.error.code, message: tokens.error.message },
          "oauth.callback token exchange failed",
        );
        clearStateCookie(reply);
        return redirectWithStatus(reply, redirectBase, returnTo, "error", tokens.error.code);
      }

      const { refreshToken, emailAddress, scopes } = tokens.data;
      const shape = providerShape(provider, emailAddress);

      // Stable credential key (NOT a label): workspace + provider + mailbox. Reconnect re-targets the
      // same row (no UNIQUE collision, no extractEmailFromLabel coupling).
      const credentialLabel = `${provider}:${emailAddress}`;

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
            type: "GMAIL_OAUTH",
            label: credentialLabel,
          },
          update: { type: "GMAIL_OAUTH" },
          select: { id: true },
        });
        credentialId = cred.id;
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
          JSON.stringify({ provider, refreshToken, emailAddress, scopes }),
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
          externalAccountId: emailAddress,
        },
        select: { id: true },
      });
      if (existingAccount) {
        await prisma.providerAccount.update({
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
        await prisma.providerAccount.create({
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
      // hit). brainConnectorKeyForProvider is the single mapping point. A
      // workspace without a brain Connection row yet (connected but not yet
      // synced) is a no-op updateMany.
      const connectorKey = brainConnectorKeyForProvider(shape.externalProvider);
      await prisma.connection.updateMany({
        where: { workspaceId: auth.workspaceId, connectorType: { key: connectorKey } },
        data: { status: "READY" },
      });

      // Do NOT register a Gmail Pub/Sub watch (deferred). The connection is READY without it; ingest
      // polls until a later stage lands realtime watch.
      clearStateCookie(reply);
      return redirectWithStatus(reply, redirectBase, returnTo, "success");
    },
  });
}
