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
import { getFirebaseAuth } from "../lib/firebase-admin.js";
import { ERROR_CODE, ERROR_MESSAGE, STATUS } from "../constants.js";

// Firebase Auth UIDs are alphanumeric, typically 28 chars. Allow up to 128 to accommodate
// custom auth / SAML / OIDC / emulator-generated UIDs. Hyphen and underscore are permitted
// (safe in composite keys, no path-traversal chars). Excluded: / . ~ * [ ] whitespace.
const UID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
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

declare module "fastify" {
  interface FastifyRequest {
    auth?: RequestAuth;
  }
  interface FastifyContextConfig {
    authRequired?: boolean;
  }
}

function extractBearerToken(header: string | undefined): string | null {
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
 * Verify a credential to a Firebase uid, swallowing any failure to null (never leak why a token
 * was rejected). The credential is EITHER a Bearer id token OR the `__session` cookie:
 *   - Bearer header: always an id token -> verifyIdToken.
 *   - `__session` cookie: in the emulator path the session route stores the raw id token
 *     (the emulator cannot createSessionCookie), so verifyIdToken; in production the route
 *     stores a real session cookie, so verifySessionCookie(cookie, true) with revocation check.
 * The emulator branch is the SAME branch the session route uses (FIREBASE_AUTH_EMULATOR_HOST),
 * keeping the set and the read coherent (ts-0 / sec-3 / cor-1).
 */
async function verifyToUid(
  credential: string,
  source: "bearer" | "cookie",
): Promise<string | null> {
  try {
    const auth = getFirebaseAuth();
    const usingEmulator = Boolean(process.env["FIREBASE_AUTH_EMULATOR_HOST"]);
    if (source === "cookie" && !usingEmulator) {
      const decoded = await auth.verifySessionCookie(credential, true);
      return decoded.uid;
    }
    const decoded = await auth.verifyIdToken(credential);
    return decoded.uid;
  } catch {
    return null; // swallow: never leak why verification failed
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
async function resolveAuth(
  prisma: PrismaClient,
  authorization: string | undefined,
  sessionCookie: string | undefined,
  isMutating: boolean,
): Promise<RequestAuth | null> {
  const bearer = extractBearerToken(authorization);
  // sec-2: on a mutating method the cookie is NOT an accepted credential; only a
  // Bearer token authenticates. A cookie-only mutating request is rejected (401).
  const credential = bearer ?? (isMutating ? null : sessionCookie || null);
  if (!credential) return null;

  const uid = await verifyToUid(credential, bearer ? "bearer" : "cookie");
  if (!uid || !UID_PATTERN.test(uid)) return null;

  const user = await prisma.user.findUnique({
    where: { authSubjectId: uid },
    select: { id: true, workspaceId: true },
  });
  if (!user) return null;

  return { userId: user.id, workspaceId: user.workspaceId };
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
      .then((auth) => {
        if (!auth) {
          sendUnauthorized(reply);
          // Do not call done(): the reply is sent, the request short-circuits.
          return;
        }
        request.auth = auth;
        // Wrap the rest of the request lifecycle in the tenant context so every downstream
        // Prisma call sees the active workspace (ALS propagates across the awaited handler).
        runWithWorkspace(auth.workspaceId, () => {
          done();
        });
      })
      .catch(() => {
        // Defensive: any unexpected error in resolution is a generic 401, never a leak.
        sendUnauthorized(reply);
      });
  };
}
