// MCP OAuth authorize + consent (M2 slice 4).
//
// GET /mcp/oauth/authorize: validate the request (response_type=code, a known
// client, an EXACT registered redirect_uri, PKCE S256 code_challenge, the RFC 8707
// resource), establish the Firebase identity (reuse the __session cookie; if
// absent, redirect into the web login with a returnTo), then either auto-approve
// (a matching prior consent exists) or render an UN-IFRAMEABLE consent screen.
// POST /mcp/oauth/consent: CSRF-checked; on approve, write McpConsent + a
// single-use McpAuthCode and redirect to the client's redirect_uri with the code;
// on deny, redirect with error=access_denied. Validation errors are 400s (never an
// open redirect). No em dashes (CLAUDE.md).

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@connectai/database";
import { resolveAuth } from "../../../middleware/auth.js";
import { publicBase, webBase } from "../../oauth/request-origin.js";
import { isNonProdEnv } from "../../../lib/env-mode.js";
import { MCP_SCOPE, mcpResourceUri } from "./tokens.js";
import { createAuthCode } from "./codes.js";
import { URL_ENCODED, urlEncodedParser, str } from "./form.js";

interface McpClient {
  clientId: string;
  clientName: string | null;
  redirectUris: string[];
  grantTypes: string[];
}

export interface AuthorizeParams {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scope: string;
  resource: string;
  state: string | undefined;
}

export type AuthorizeValidation =
  | { ok: true; params: AuthorizeParams }
  | { ok: false; error: string; description: string };

/**
 * Validate the authorize request against the registered client + expected
 * resource. Pure (the client + expectedResource are passed in) so it is unit
 * testable. Does not redirect; the caller 400s on any error.
 */
export function validateAuthorizeParams(
  query: Record<string, unknown>,
  client: McpClient,
  expectedResource: string,
): AuthorizeValidation {
  if (str(query["response_type"]) !== "code") {
    return { ok: false, error: "unsupported_response_type", description: "response_type must be code" };
  }
  if (!client.grantTypes.includes("authorization_code")) {
    return {
      ok: false,
      error: "unauthorized_client",
      description: "client is not registered for the authorization_code grant",
    };
  }
  const redirectUri = str(query["redirect_uri"]);
  if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
    return {
      ok: false,
      error: "invalid_request",
      description: "redirect_uri must exactly match a registered redirect_uri",
    };
  }
  const codeChallenge = str(query["code_challenge"]);
  if (!codeChallenge) {
    return { ok: false, error: "invalid_request", description: "code_challenge is required (PKCE)" };
  }
  if (str(query["code_challenge_method"]) !== "S256") {
    return { ok: false, error: "invalid_request", description: "code_challenge_method must be S256" };
  }
  const resource = str(query["resource"]);
  if (resource !== expectedResource) {
    return {
      ok: false,
      error: "invalid_target",
      description: "resource must be the canonical MCP server URI (RFC 8707)",
    };
  }
  const scope = str(query["scope"]) ?? MCP_SCOPE;
  if (scope !== MCP_SCOPE) {
    return { ok: false, error: "invalid_scope", description: `only ${MCP_SCOPE} is supported` };
  }
  return {
    ok: true,
    params: { clientId: client.clientId, redirectUri, codeChallenge, scope, resource, state: str(query["state"]) },
  };
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface ConsentHtmlOptions {
  clientName: string;
  redirectUri: string;
  scope: string;
  csrfToken: string;
  params: AuthorizeParams;
}

/** Render the consent screen. All interpolated values are HTML-escaped. */
export function renderConsentHtml(opts: ConsentHtmlOptions): string {
  const hidden = (name: string, value: string | undefined): string =>
    value === undefined ? "" : `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`;
  const p = opts.params;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Connect to ConnectAI</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body>
<main style="max-width:32rem;margin:3rem auto;font-family:system-ui,sans-serif;line-height:1.5">
<h1>Connect your agent to ConnectAI</h1>
<p><strong>${escapeHtml(opts.clientName)}</strong> is requesting read-only access to your
ConnectAI information bank (scope <code>${escapeHtml(opts.scope)}</code>).</p>
<p>It will be able to <strong>search and read</strong> your connected sources. It cannot take actions.</p>
<p style="background:#fff8e1;padding:0.75rem;border-radius:0.5rem">Heads up: approving lets this client
send your raw content to its own AI model provider, which is outside ConnectAI. You can revoke access
at any time.</p>
<p>Redirect to: <code>${escapeHtml(opts.redirectUri)}</code></p>
<form method="POST" action="/mcp/oauth/consent">
${hidden("response_type", "code")}
${hidden("client_id", p.clientId)}
${hidden("redirect_uri", p.redirectUri)}
${hidden("code_challenge", p.codeChallenge)}
${hidden("code_challenge_method", "S256")}
${hidden("scope", p.scope)}
${hidden("resource", p.resource)}
${hidden("state", p.state)}
${hidden("csrf", opts.csrfToken)}
<button type="submit" name="decision" value="approve">Approve</button>
<button type="submit" name="decision" value="deny">Deny</button>
</form>
</main></body></html>`;
}

const CSRF_COOKIE_BASE = "mcp_consent_csrf";

function csrfCookieName(): string {
  // __Host- prefix requires Secure; only usable over https (prod). In dev (http) a
  // plain name is used so the cookie is accepted.
  return isNonProdEnv() ? CSRF_COOKIE_BASE : `__Host-${CSRF_COOKIE_BASE}`;
}

function setCsrfCookie(reply: FastifyReply, token: string): void {
  void reply.setCookie(csrfCookieName(), token, {
    httpOnly: true,
    secure: !isNonProdEnv(),
    sameSite: "lax",
    path: "/",
  });
}

/** Build the redirect-back URL, preserving any query already on redirect_uri. */
function buildRedirect(redirectUri: string, params: Record<string, string>): string {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

function setUnframeable(reply: FastifyReply): void {
  void reply.header("X-Frame-Options", "DENY").header("Content-Security-Policy", "frame-ancestors 'none'");
}

async function findClient(prisma: PrismaClient, clientId: string | undefined): Promise<McpClient | null> {
  if (!clientId) return null;
  return prisma.mcpOAuthClient.findUnique({
    where: { clientId },
    select: { clientId: true, clientName: true, redirectUris: true, grantTypes: true },
  });
}

// Loop-breaker sentinel (CON-9). loginRedirect appends this to the returnTo it
// sends to the web login. If the browser bounces back to authorize STILL without a
// session cookie (the cookie was never established, or is blocked / stripped), the
// second pass sees the sentinel and renders a clear error instead of redirecting to
// login again, which would otherwise be an infinite redirect death loop. It is a
// pure navigation marker: validateAuthorizeParams reads only the known OAuth params,
// and the client redirect is rebuilt from v.params (never the raw URL), so the
// sentinel never leaks downstream.
const LOGIN_RETRY_PARAM = "mcp_login_retry";

/** A terminal, un-iframeable error page shown when the login round-trip did not yield a session cookie. */
function renderSessionMissingHtml(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Sign-in did not complete</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body>
<main style="max-width:32rem;margin:3rem auto;font-family:system-ui,sans-serif;line-height:1.5">
<h1>Sign-in did not complete</h1>
<p>You returned from sign-in but ConnectAI did not receive a session for this browser, so the
connection cannot continue. This is usually caused by third-party cookies being blocked, or by
signing in to a different ConnectAI account in another tab.</p>
<p>To continue: open ConnectAI in this browser, sign in (or sign out and back in), then start the
connection from your agent again.</p>
</main></body></html>`;
}

async function loginRedirect(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  // No session: bounce to the web login, returning here afterward. CON-9 loop-breaker:
  // if we ALREADY bounced once (the sentinel is present) and are still unauthenticated,
  // stop and render an error rather than redirecting into login again forever.
  const here = new URL(`${publicBase(request)}${request.url}`);
  if (here.searchParams.get(LOGIN_RETRY_PARAM) === "1") {
    setUnframeable(reply);
    void reply.code(401).type("text/html").send(renderSessionMissingHtml());
    return;
  }
  here.searchParams.set(LOGIN_RETRY_PARAM, "1");
  const target = `${webBase()}/login?returnTo=${encodeURIComponent(here.toString())}`;
  void reply.redirect(target);
}

export function registerAuthorizeRoutes(app: FastifyInstance, prisma: PrismaClient): void {
  // GET /mcp/oauth/authorize
  app.get("/mcp/oauth/authorize", { config: { authRequired: false } }, async (request, reply) => {
    const query = (request.query ?? {}) as Record<string, unknown>;
    const client = await findClient(prisma, str(query["client_id"]));
    if (!client) {
      void reply.code(400).type("text/plain").send("invalid_client: unknown client_id");
      return;
    }
    const expectedResource = mcpResourceUri(publicBase(request));
    const v = validateAuthorizeParams(query, client, expectedResource);
    if (!v.ok) {
      void reply.code(400).type("text/plain").send(`${v.error}: ${v.description}`);
      return;
    }

    const auth = await resolveAuth(prisma, undefined, request.cookies?.["__session"], false);
    if (!auth.ok) {
      await loginRedirect(request, reply);
      return;
    }
    const { userId, workspaceId } = auth.auth;

    // Auto-approve when a matching, non-revoked consent already exists.
    const existing = await prisma.mcpConsent.findUnique({
      where: { workspaceId_userId_clientId: { workspaceId, userId, clientId: v.params.clientId } },
      select: { revokedAt: true, scope: true, redirectUri: true },
    });
    const matches =
      existing &&
      !existing.revokedAt &&
      existing.scope === v.params.scope &&
      existing.redirectUri === v.params.redirectUri;
    if (matches) {
      const code = await createAuthCode(prisma, {
        clientId: v.params.clientId,
        workspaceId,
        userId,
        redirectUri: v.params.redirectUri,
        codeChallenge: v.params.codeChallenge,
        scope: v.params.scope,
        resource: v.params.resource,
      });
      const redirectParams: Record<string, string> = { code };
      if (v.params.state) redirectParams["state"] = v.params.state;
      void reply.redirect(buildRedirect(v.params.redirectUri, redirectParams));
      return;
    }

    // Otherwise render the consent screen (un-iframeable + a CSRF cookie).
    const csrf = randomBytes(24).toString("base64url");
    setCsrfCookie(reply, csrf);
    setUnframeable(reply);
    void reply.type("text/html").send(
      renderConsentHtml({
        clientName: client.clientName ?? client.clientId,
        redirectUri: v.params.redirectUri,
        scope: v.params.scope,
        csrfToken: csrf,
        params: v.params,
      }),
    );
  });

  // POST /mcp/oauth/consent, inside an encapsulated child plugin that parses the
  // url-encoded form body (the rest of the app uses JSON; this stays scoped).
  void app.register(async (consent) => {
    consent.addContentTypeParser(URL_ENCODED, { parseAs: "string" }, urlEncodedParser);

    consent.post("/mcp/oauth/consent", { config: { authRequired: false } }, async (request, reply) => {
      const body = (request.body ?? {}) as Record<string, unknown>;

      // CSRF: the form token must match the __Host-/dev cookie.
      const cookieToken = request.cookies?.[csrfCookieName()];
      if (!cookieToken || str(body["csrf"]) !== cookieToken) {
        void reply.code(400).type("text/plain").send("invalid_request: CSRF check failed");
        return;
      }

      const client = await findClient(prisma, str(body["client_id"]));
      if (!client) {
        void reply.code(400).type("text/plain").send("invalid_client: unknown client_id");
        return;
      }
      const expectedResource = mcpResourceUri(publicBase(request));
      const v = validateAuthorizeParams(body, client, expectedResource);
      if (!v.ok) {
        void reply.code(400).type("text/plain").send(`${v.error}: ${v.description}`);
        return;
      }

      const auth = await resolveAuth(prisma, undefined, request.cookies?.["__session"], false);
      if (!auth.ok) {
        void reply.code(401).type("text/plain").send("login required");
        return;
      }
      const { userId, workspaceId } = auth.auth;

      // Deny -> redirect with the OAuth error (redirect_uri is validated above).
      if (str(body["decision"]) !== "approve") {
        const denyParams: Record<string, string> = { error: "access_denied" };
        if (v.params.state) denyParams["state"] = v.params.state;
        void reply.redirect(buildRedirect(v.params.redirectUri, denyParams));
        return;
      }

      // Approve: record consent (idempotent per workspace+user+client) + a code.
      await prisma.mcpConsent.upsert({
        where: { workspaceId_userId_clientId: { workspaceId, userId, clientId: v.params.clientId } },
        update: { scope: v.params.scope, redirectUri: v.params.redirectUri, revokedAt: null },
        create: {
          workspaceId,
          userId,
          clientId: v.params.clientId,
          scope: v.params.scope,
          redirectUri: v.params.redirectUri,
        },
      });
      const code = await createAuthCode(prisma, {
        clientId: v.params.clientId,
        workspaceId,
        userId,
        redirectUri: v.params.redirectUri,
        codeChallenge: v.params.codeChallenge,
        scope: v.params.scope,
        resource: v.params.resource,
      });
      const okParams: Record<string, string> = { code };
      if (v.params.state) okParams["state"] = v.params.state;
      void reply.redirect(buildRedirect(v.params.redirectUri, okParams));
    });
  });
}
