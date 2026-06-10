// Fastify onRequest auth hook. Lifted-adapted from three sources:
//   - crew-workforce Stafr require-auth.ts (Bearer extract + verifyIdToken + UID_PATTERN guard,
//     swallow verify errors to a generic 401, no leak) and verify.ts (resolve the DB user, then
//     the user's single workspace -> { userId, workspaceId }).
//   - FairShareEstate transport/rest/middleware/auth.ts (honor authRequired:false, else
//     resolve-or-401 with the error envelope) and lib/auth.ts (extractToken / swallow-to-null).
//
// Adaptation:
//   - Web Request -> Fastify request.headers.authorization (lowercased string).
//   - Stafr `firebaseUid` -> connectai `User.authSubjectId @unique`; `user.workspace.id` ->
//     `user.workspaceId` scalar (D1: 1 user = 1 workspace; no Workspace.userId back-relation).
//   - On success the hook attaches { userId, workspaceId } to request.auth AND runs the request
//     continuation inside runWithWorkspace(workspaceId, done) so every downstream Prisma call
//     observes the active tenant (the ALS-bound $extends backstop in @connectai/database).
//   - The route's authRequired is read from request.routeOptions.config.authRequired (Fastify v5),
//     stashed there by the adapter at registration time. Default true.

import type { FastifyReply, FastifyRequest, HookHandlerDoneFunction } from "fastify";
import type { PrismaClient } from "@connectai/database";
import { runWithWorkspace } from "@connectai/database";
import { getIdentityProvider } from "../auth/provider-registry.js";
import { ERROR_CODE, ERROR_MESSAGE, STATUS } from "../constants.js";

// Firebase Auth UIDs are alphanumeric, typically 28 chars. Allow up to 128 to accommodate
// custom auth / SAML / OIDC / emulator-generated UIDs. Hyphen, underscore, and COLON are permitted:
// colon namespaces the self-host subjects (local:<uuid>, oidc:<iss>:<sub>) the IdentityProvider
// seam emits, and is safe in composite keys (no path-traversal). The OIDC issuer in the subject is
// a URL whose "https://" introduces "/" and "." which the pattern still excludes, so the OIDC
// subject is length-bounded here; that is acceptable because the subject is used only as an exact
// User.authSubjectId lookup key (never a path), and a too-long / disallowed-char subject simply
// fails the lookup. Excluded: / . ~ * [ ] whitespace.
const UID_PATTERN = /^[a-zA-Z0-9_:-]{1,128}$/;
const BEARER_PREFIX = "Bearer ";

// State-changing HTTP methods. For these the auth hook requires a Bearer token
// and REFUSES cookie-only auth (the documented Bearer-for-mutations / CSRF gate;
// see resolveAuth). A GET/HEAD/OPTIONS may still authenticate cookie-only (the
// OAuth authorize navigation is a cookie-borne GET).
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// request.auth shape attached on a successful authed request.
export interface RequestAuth {
  userId: string;
  workspaceId: string;
}

// Why a request was rejected. Logged server-side ONLY (never in the response: the 401 body stays
// the generic ERROR_MESSAGE.unauthorized so we never leak why a token failed). This is the
// instrumentation that turns an opaque prod 401 into a diagnosable one:
//   - no-credential : neither a Bearer header nor an accepted cookie was present.
//   - verify-failed : the credential did not verify to a uid (bad/expired/wrong-project token, OR
//                     firebase-admin init threw, e.g. a malformed FIREBASE_SERVICE_ACCOUNT_JSON).
//                     `detail` carries the underlying error message for the server log.
//   - uid-invalid   : verification returned a uid that failed UID_PATTERN.
//   - user-not-found: the uid verified but no User row maps to it (e.g. never provisioned).
export type AuthFailure =
  | { reason: "no-credential" }
  | { reason: "verify-failed"; source: "bearer" | "cookie"; detail: string }
  | { reason: "uid-invalid" }
  | { reason: "user-not-found"; uid: string };

type AuthResult =
  | { ok: true; auth: RequestAuth }
  | { ok: false; failure: AuthFailure };

declare module "fastify" {
  interface FastifyRequest {
    auth?: RequestAuth;
  }
  interface FastifyContextConfig {
    authRequired?: boolean;
  }
}

export function extractBearerToken(header: string | undefined): string | null {
  if (!header || !header.startsWith(BEARER_PREFIX)) return null;
  const token = header.slice(BEARER_PREFIX.length).trim();
  return token || null;
}

function sendUnauthorized(reply: FastifyReply): void {
  void reply.code(STATUS.unauthorized).send({
    ok: false,
    error: {
      code: ERROR_CODE.unauthorized,
      message: ERROR_MESSAGE.unauthorized,
    },
  });
}

/**
 * Verify a credential to a stable subject (uid), swallowing any failure to an { error } string
 * (never leak why a credential was rejected). The credential is EITHER a Bearer token OR the
 * `__session` cookie; the active IdentityProvider (selected by AUTH_MODE via the registry) owns the
 * per-source branch logic:
 *   - firebase (default): Bearer -> verifyIdToken; cookie -> verifySessionCookie (or verifyIdToken
 *     under the emulator). This is byte-identical to the prior inline Firebase path.
 *   - local: the jose HS256 __session JWT verifies the same whether Bearer or cookie.
 *   - oidc: the OIDC id token verifies against the issuer JWKS.
 * The provider's verify NEVER throws to the client (it returns { ok:false, error }); we map that to
 * { error } so the hook can log it server-side while the response stays a generic 401.
 */
async function verifyToUid(
  credential: string,
  source: "bearer" | "cookie",
): Promise<{ uid: string } | { error: string }> {
  // The provider's verify already swallows its own throws to { ok:false, error }. The try/catch
  // here is a defensive backstop (e.g. a provider construction throw) so a verify failure is always
  // an { error } the hook logs, never a thrown leak.
  try {
    const res = await getIdentityProvider().verify(credential, source);
    return res.ok ? { uid: res.subject } : { error: res.error };
  } catch (cause) {
    return { error: cause instanceof Error ? cause.message : String(cause) };
  }
}

/**
 * Resolve { userId, workspaceId } from the verified Firebase credential, or null on any failure.
 * The Bearer `Authorization` header takes precedence; the httpOnly `__session` cookie is the
 * FALLBACK when no Bearer header is present (so the cookie the /auth/session route sets is
 * actually consumed). The User lookup runs with NO ambient workspace context (the
 * @connectai/database $extends exempts the pre-auth lookup).
 *
 * CSRF GATE (sec-2, enforced): cookie-borne auth is vulnerable to CSRF on STATE-CHANGING routes.
 * M5b adds cookie-reachable mutating tenant routes (POST /insights/:id/draft, POST
 * /insights/:id/dismiss, POST /proposals/:id/decision), so the earlier "F1 has no mutating tenant
 * routes" assumption no longer holds. The rule is now: a STATE-CHANGING method (POST/PUT/PATCH/
 * DELETE) requires the Bearer token and does NOT accept cookie-only auth. The SPA already sends
 * the Bearer on every fetch, so this is transparent to it; it definitively closes the CSRF vector
 * (a forged cross-site form/img can ride the cookie but cannot set the Authorization header). The
 * one cookie-only path (the GET /oauth/:provider/authorize navigation) is a GET and stays
 * cookie-allowed. `isMutating` is passed in from the hook (the request method).
 */
export async function resolveAuth(
  prisma: PrismaClient,
  authorization: string | undefined,
  sessionCookie: string | undefined,
  isMutating: boolean,
): Promise<AuthResult> {
  const bearer = extractBearerToken(authorization);
  // sec-2: on a mutating method the cookie is NOT an accepted credential; only a
  // Bearer token authenticates. A cookie-only mutating request is rejected (401).
  const credential = bearer ?? (isMutating ? null : sessionCookie || null);
  if (!credential) return { ok: false, failure: { reason: "no-credential" } };

  const source = bearer ? "bearer" : "cookie";
  const verified = await verifyToUid(credential, source);
  if ("error" in verified) {
    return { ok: false, failure: { reason: "verify-failed", source, detail: verified.error } };
  }
  if (!UID_PATTERN.test(verified.uid)) {
    return { ok: false, failure: { reason: "uid-invalid" } };
  }

  const user = await prisma.user.findUnique({
    where: { authSubjectId: verified.uid },
    select: { id: true, workspaceId: true },
  });
  if (!user) {
    return { ok: false, failure: { reason: "user-not-found", uid: verified.uid } };
  }

  return { ok: true, auth: { userId: user.id, workspaceId: user.workspaceId } };
}

/**
 * Build the onRequest auth hook. Honors authRequired:false (returns without auth). For a
 * protected route: resolve-or-401, then run the continuation inside the tenant ALS context.
 *
 * Identity is ALWAYS resolved via Firebase (resolveAuth -> verifyToUid -> verifyIdToken /
 * verifySessionCookie). In local dev the Firebase Auth emulator
 * (FIREBASE_AUTH_EMULATOR_HOST) signs the tokens that verifyIdToken validates; in production
 * the same path validates real Firebase tokens. There is no bypass.
 */
export function createAuthHook(prisma: PrismaClient) {
  return function authHook(
    request: FastifyRequest,
    reply: FastifyReply,
    done: HookHandlerDoneFunction,
  ): void {
    const authRequired = request.routeOptions?.config?.authRequired ?? true;
    if (authRequired === false) {
      done();
      return;
    }

    // The Bearer header takes precedence; `request.cookies.__session` (populated by
    // @fastify/cookie) is the fallback credential ONLY on non-mutating (GET/HEAD/OPTIONS)
    // methods. On a state-changing method the cookie is refused and a Bearer is required
    // (sec-2 CSRF gate). See resolveAuth's CSRF GATE note.
    const isMutating = MUTATING_METHODS.has((request.method || "").toUpperCase());
    resolveAuth(
      prisma,
      request.headers.authorization,
      request.cookies?.["__session"],
      isMutating,
    )
      .then((result) => {
        if (!result.ok) {
          // Server-side ONLY: log WHY so an opaque prod 401 becomes diagnosable (a wrong-project /
          // expired token vs a misconfigured firebase-admin vs an unprovisioned user all read the
          // same to the client). The response stays the generic 401; the reason never leaves the
          // server log. warn (not error): a rejected request is an expected, non-paging event.
          request.log.warn(
            { authFailure: result.failure, method: request.method, url: request.url },
            "auth rejected",
          );
          sendUnauthorized(reply);
          // Do not call done(): the reply is sent, the request short-circuits.
          return;
        }
        request.auth = result.auth;
        // Wrap the rest of the request lifecycle in the tenant context so every downstream
        // Prisma call sees the active workspace (ALS propagates across the awaited handler).
        runWithWorkspace(result.auth.workspaceId, () => {
          done();
        });
      })
      .catch((cause) => {
        // Defensive: any unexpected error in resolution is a generic 401, never a leak. Log the
        // cause server-side so an unexpected throw is not silently invisible.
        request.log.error(
          { err: cause, method: request.method, url: request.url },
          "auth resolution threw",
        );
        sendUnauthorized(reply);
      });
  };
}
