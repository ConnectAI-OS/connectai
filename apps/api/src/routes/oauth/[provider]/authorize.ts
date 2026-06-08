// GET /oauth/:provider/authorize. Kicks off the Google OAuth round-trip. Rebuilt as a generic
// Fastify handler from the predecessor Next.js authorize route. Mints a signed state token (HMAC over
// { workspaceId, returnTo, provider, ts, nonce } keyed off OAUTH_STATE_SECRET) so the callback can
// verify the round-trip without trusting client-supplied data. predecessor's workerId is dropped: ConnectAI
// has no worker entity; the connection attaches at the workspace level.
//
// authRequired:true: the F1 onRequest auth hook resolves { userId, workspaceId } from the verified
// session BEFORE this handler runs, so workspaceId comes from request.auth ONLY, never from input.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  createOAuthStatePayload,
  getOAuthConfig,
  getOAuthEnv,
  oauthStateCookieOptions,
  OAUTH_STATE_COOKIE,
  safeReturnTo,
  signOAuthState,
} from "@connectai/connections";
import { STATUS } from "../../../constants.js";
import { publicBase, webBase } from "../request-origin.js";

type ProviderParams = { provider: string };
type AuthorizeQuery = { returnTo?: string };

export function registerOAuthAuthorizeRoute(app: FastifyInstance): void {
  app.route<{ Params: ProviderParams; Querystring: AuthorizeQuery }>({
    method: "GET",
    url: "/oauth/:provider/authorize",
    config: { authRequired: true },
    handler: async (
      request: FastifyRequest<{
        Params: ProviderParams;
        Querystring: AuthorizeQuery;
      }>,
      reply: FastifyReply,
    ) => {
      // apiBase (publicBase) is the base for the token-exchange redirect_uri ONLY (it must byte-match
      // the Google console). The pre-round-trip error redirects (unsupported / missing_config) bounce
      // the founder back to the SPA, so they resolve against the configured WEB ORIGIN, not the api
      // origin (which would 404). Same WEB_ORIGIN env the CORS config + callback use.
      const apiBase = publicBase(request);
      const webRedirectBase = webBase();

      // request.auth is set by the F1 auth hook (authRequired:true). Defensive: if absent, 401.
      const auth = request.auth;
      if (!auth) {
        return reply.code(STATUS.unauthorized).send({
          ok: false,
          error: { code: "unauthorized", message: "Missing or invalid auth token." },
        });
      }

      const { provider } = request.params;
      const config = getOAuthConfig(provider);
      if (!config) {
        return reply.redirect(
          `${webRedirectBase}/connections?oauth=unsupported&provider=${encodeURIComponent(provider)}`,
        );
      }

      const env = getOAuthEnv(config);
      if (!env.clientId) {
        return reply.redirect(
          `${webRedirectBase}/connections?oauth=missing_config&provider=${encodeURIComponent(provider)}`,
        );
      }

      const returnTo = safeReturnTo(request.query.returnTo);

      let stateToken: string;
      try {
        const payload = createOAuthStatePayload({
          workspaceId: auth.workspaceId,
          returnTo,
          provider,
        });
        stateToken = signOAuthState(payload);
      } catch {
        // signing failed (OAUTH_STATE_SECRET unset): redirect rather than 500.
        return reply.redirect(
          `${webRedirectBase}/connections?oauth=missing_config&provider=${encodeURIComponent(provider)}&reason=signing`,
        );
      }

      const redirectUri = `${apiBase}/oauth/${provider}/callback`;

      const authUrl = new URL(env.authorizationUrl);
      authUrl.searchParams.set("response_type", "code");
      authUrl.searchParams.set("client_id", env.clientId);
      authUrl.searchParams.set("redirect_uri", redirectUri);
      // Join scopes with the provider's separator (space for Google, comma for Slack). Omit the
      // param entirely when there are no scopes (Notion has no granular OAuth scopes).
      if (config.scopes.length > 0 && !config.omitScopeParam) {
        authUrl.searchParams.set("scope", config.scopes.join(config.scopeSeparator ?? " "));
      }
      authUrl.searchParams.set("state", stateToken);
      for (const [key, value] of Object.entries(config.authorizationParams ?? {})) {
        authUrl.searchParams.set(key, value);
      }

      reply.setCookie(OAUTH_STATE_COOKIE, stateToken, oauthStateCookieOptions());
      return reply.redirect(authUrl.toString());
    },
  });
}
