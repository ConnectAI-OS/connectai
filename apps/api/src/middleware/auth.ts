// Fastify onRequest auth hook. Lifted-adapted from three sources:
//   - crew-workforce Stafr require-auth.ts (Bearer extract + verifyIdToken + UID_PATTERN guard,
//     swallow verify errors to a generic 401, no leak) and verify.ts (resolve the DB user, then
//     the user's single workspace -> { userId, workspaceId }).
//   - FairShareEstate transport/rest/middleware/auth.ts (honor authRequired:false, else
//     resolve-or-401 with the error envelope) and lib/auth.ts (extractToken / swallow-to-null).
//
// Adaptation:
//   - Web Request -> Fastify request.headers.authorization (lowercased string).
//   - Stafr `firebaseUid` -> cobrain `User.authSubjectId @unique`; `user.workspace.id` ->
//     `user.workspaceId` scalar (D1: 1 user = 1 workspace; no Workspace.userId back-relation).
//   - On success the hook attaches { userId, workspaceId } to request.auth AND runs the request
//     continuation inside runWithWorkspace(workspaceId, done) so every downstream Prisma call
//     observes the active tenant (the ALS-bound $extends backstop in @cobrain/database).
//   - The route's authRequired is read from request.routeOptions.config.authRequired (Fastify v5),
//     stashed there by the adapter at registration time. Default true.

import type { FastifyReply, FastifyRequest, HookHandlerDoneFunction } from "fastify";
import type { PrismaClient } from "@cobrain/database";
import { runWithWorkspace } from "@cobrain/database";
import { getFirebaseAuth } from "../lib/firebase-admin.js";
import { isNonProdEnv } from "../lib/env-mode.js";
import { ERROR_CODE, ERROR_MESSAGE, STATUS } from "../constants.js";

// Firebase Auth UIDs are alphanumeric, typically 28 chars. Allow up to 128 to accommodate
// custom auth / SAML / OIDC / emulator-generated UIDs. Hyphen and underscore are permitted
// (safe in composite keys, no path-traversal chars). Excluded: / . ~ * [ ] whitespace.
const UID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const BEARER_PREFIX = "Bearer ";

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
 * @cobrain/database $extends exempts the pre-auth lookup).
 *
 * CSRF NOTE (documented follow-up): cookie-borne auth is vulnerable to CSRF on STATE-CHANGING
 * routes. F1 has no mutating tenant routes (the only authed route is a GET), so this is safe for
 * now, but before any mutating route trusts the cookie a CSRF defense (double-submit token or
 * SameSite=strict + origin check) MUST be added. Until then treat the cookie as read-only auth.
 */
async function resolveAuth(
  prisma: PrismaClient,
  authorization: string | undefined,
  sessionCookie: string | undefined,
): Promise<RequestAuth | null> {
  const bearer = extractBearerToken(authorization);
  const credential = bearer ?? (sessionCookie || null);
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
 * HARD-GATED local-dev auth shim (stage/queryable-demo). When BOTH:
 *   - isNonProdEnv() (NODE_ENV is EXACTLY 'development' or 'test'), AND
 *   - COBRAIN_DEV_AUTH_SUBJECT is set to a non-empty authSubjectId,
 * the hook resolves request.auth DIRECTLY from that subject (no Firebase token),
 * so authed routes are reachable in local dev WITHOUT a Firebase emulator. This
 * is the documented, reliable fallback to the emulator (firebase-tools / the
 * Java emulator are not provisioned in this environment).
 *
 * IMPOSSIBLE IN PRODUCTION (fail-closed): isNonProdEnv() defaults to false for
 * any NODE_ENV that is not exactly 'development'/'test' (including undefined, '',
 * 'production', 'staging', typos), and the env var must be explicitly set. On
 * any production-or-unknown deploy the shim is off. Returns the resolved subject
 * only when a matching User row exists (so a typo'd subject is a clean 401,
 * never a bypass). buildServer additionally THROWS at boot if this env is set
 * outside a dev environment, so the backdoor env can never silently ship.
 */
function devAuthSubject(): string | null {
  if (!isNonProdEnv()) return null;
  const subject = process.env["COBRAIN_DEV_AUTH_SUBJECT"];
  return subject && subject.trim().length > 0 ? subject.trim() : null;
}

async function resolveDevShimAuth(
  prisma: PrismaClient,
  subject: string,
): Promise<RequestAuth | null> {
  if (!UID_PATTERN.test(subject)) return null;
  const user = await prisma.user.findUnique({
    where: { authSubjectId: subject },
    select: { id: true, workspaceId: true },
  });
  if (!user) return null;
  return { userId: user.id, workspaceId: user.workspaceId };
}

/**
 * The active dev-auth shim subject, or null when the shim is not armed. Exposed
 * so the boot path can emit a loud one-time warning naming the subject (the
 * shim bypasses Firebase verification entirely; an operator must never see this
 * line outside local dev).
 */
export function activeDevAuthSubject(): string | null {
  return devAuthSubject();
}

/**
 * Loud, one-time boot warning when the dev-auth shim is armed. Names the subject
 * so it is obvious in the logs that Firebase verification is being bypassed.
 * Call ONCE from buildServer.
 */
export function warnIfDevAuthShimActive(
  log?: { warn: (msg: string) => void },
): void {
  const subject = devAuthSubject();
  if (!subject) return;
  const msg =
    `DEV AUTH SHIM ACTIVE: bypassing Firebase verification, auth=${subject}; ` +
    `never use outside local dev`;
  if (log) {
    log.warn(msg);
  } else {
    console.warn(msg);
  }
}

/**
 * Build the onRequest auth hook. Honors authRequired:false (returns without auth). For a
 * protected route: resolve-or-401, then run the continuation inside the tenant ALS context.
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

    // HARD-GATED dev shim (non-production + explicit COBRAIN_DEV_AUTH_SUBJECT).
    // When active it short-circuits Firebase verification entirely. A Bearer
    // header, if present, still takes precedence (so a real token path is
    // unaffected); the shim only fires when no usable credential resolves it.
    const shimSubject = devAuthSubject();
    if (shimSubject && !extractBearerToken(request.headers.authorization)) {
      resolveDevShimAuth(prisma, shimSubject)
        .then((auth) => {
          if (!auth) {
            sendUnauthorized(reply);
            return;
          }
          request.auth = auth;
          runWithWorkspace(auth.workspaceId, () => {
            done();
          });
        })
        .catch(() => sendUnauthorized(reply));
      return;
    }

    // The Bearer header takes precedence; `request.cookies.__session` (populated by
    // @fastify/cookie) is the fallback credential. See resolveAuth's CSRF note.
    resolveAuth(
      prisma,
      request.headers.authorization,
      request.cookies?.["__session"],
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
