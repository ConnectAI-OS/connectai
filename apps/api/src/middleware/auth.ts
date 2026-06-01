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
 * Resolve { userId, workspaceId } from the verified Firebase token, or null on any failure.
 * Verify errors are swallowed (no leak of why a token was rejected). The User lookup runs with
 * NO ambient workspace context (the @cobrain/database $extends exempts the pre-auth lookup).
 */
async function resolveAuth(
  prisma: PrismaClient,
  authorization: string | undefined,
): Promise<RequestAuth | null> {
  const token = extractBearerToken(authorization);
  if (!token) return null;

  let uid: string;
  try {
    const decoded = await getFirebaseAuth().verifyIdToken(token);
    uid = decoded.uid;
  } catch {
    return null; // swallow: never leak why verification failed
  }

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

    resolveAuth(prisma, request.headers.authorization)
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
