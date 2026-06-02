// GET /oauth/:provider/callback. Completes the Google OAuth round-trip. ONE generic Fastify handler
// replacing the Stafr 365-line Next.js callback. Flow (spec step 5):
//   1. workspaceId from request.auth ONLY (F1), cross-checked against the signed state payload.
//   2. Verify state: cookie present + signature valid + query present + cookie/query byte-equality +
//      decoded.provider === provider + decoded.workspaceId === workspaceId. Any miss -> clear cookie,
//      redirect safeReturnTo with state_mismatch, write nothing.
//   3. exchangeGoogleCode -> { refreshToken, emailAddress, scopes } (no access token persisted).
//   4. Upsert Credential by a STABLE key (workspaceId + provider + externalAccountId), NOT a label.
//   5. writeSecret(cred_<id>, { provider, refreshToken, emailAddress, scopes }). Refresh token only.
//   6. Upsert ProviderConnection(READY) + ProviderAccount(READY).
//   7. Clear cookie, redirect safeReturnTo with success.
// Dropped vs Stafr: workerId, label-as-key fragility, and the Gmail Pub/Sub watch (deferred).
//
// All Prisma writes go through the F1 workspace-scoped client (the ALS context set by the auth hook),
// so a cross-tenant workspaceId cannot be written.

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
import { publicBase } from "../request-origin.js";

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
      const base = publicBase(request);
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
        return redirectWithStatus(reply, base, "/connections", "unsupported");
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
          base,
          safeReturnTo(decoded?.returnTo),
          "state_mismatch",
        );
      }

      const returnTo = safeReturnTo(decoded.returnTo);
      const redirectUri = `${base}/oauth/${provider}/callback`;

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
        return redirectWithStatus(reply, base, returnTo, "error", tokens.error.code);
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
          base,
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
          base,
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
      await prisma.providerAccount.upsert({
        where: {
          connectionId_kind_externalAccountId: {
            connectionId: connection.id,
            kind: shape.kind,
            externalAccountId: emailAddress,
          },
        },
        create: {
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
        update: {
          credentialId,
          status: "READY",
          displayName: shape.displayName,
          accountUrl: shape.accountUrl,
          metadata: { source: "oauth", scopes },
          lastError: null,
        },
        select: { id: true },
      });

      // Do NOT register a Gmail Pub/Sub watch (deferred). The connection is READY without it; ingest
      // polls until a later stage lands realtime watch.
      clearStateCookie(reply);
      return redirectWithStatus(reply, base, returnTo, "success");
    },
  });
}
