// LocalIdentityProvider: the self-host (AUTH_MODE=local) auth path. First-party credentials, no
// Firebase project. Passwords are hashed with argon2id (@node-rs/argon2, prebuilt, no node-gyp) at
// OWASP-minimum params; sessions are jose HS256 tokens signed with the vault-sourced instance key
// and carried in the __session cookie. verify never throws to the client (any failure -> { ok:false }).

import { randomUUID } from "node:crypto";
import { hash, verify as argonVerify } from "@node-rs/argon2";
import { SignJWT, jwtVerify } from "jose";
import type { PrismaClient } from "@connectai/database";
import { getSessionSigningKey } from "./session-key.js";
import type { IdentityProvider, VerifyResult } from "./identity-provider.js";

// OWASP minimum for argon2id (memory 19 MiB, 2 iterations, single lane). The @node-rs option names
// map directly to the argon2 cost parameters.
const ARGON = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
// Session TTL: 5 days, matching the Firebase session cookie maxAge in routes/auth/session.ts.
const SESSION_TTL_S = 60 * 60 * 24 * 5;

export async function hashPassword(pw: string): Promise<string> {
  return hash(pw, ARGON);
}

export async function verifyPassword(hashStr: string, pw: string): Promise<boolean> {
  // argonVerify throws on a malformed hash string; treat that as a non-match (never leak the reason).
  try {
    return await argonVerify(hashStr, pw);
  } catch {
    return false;
  }
}

export async function issueSession(subject: string): Promise<string> {
  const key = await getSessionSigningKey();
  return new SignJWT({ sub: subject })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_S}s`)
    .sign(key);
}

export class LocalIdentityProvider implements IdentityProvider {
  readonly mode = "local" as const;

  // The local session JWT verifies identically whether it arrived as a Bearer token or the __session
  // cookie (it is the same signed value), so `source` does not branch the logic. TS lets an
  // implementing method take FEWER params than the IdentityProvider.verify seam, so it is dropped
  // (the repo eslint flags an unused arg even when underscore-prefixed; ts-4).
  async verify(credential: string): Promise<VerifyResult> {
    try {
      const key = await getSessionSigningKey();
      const { payload } = await jwtVerify(credential, key, { algorithms: ["HS256"] });
      if (typeof payload.sub !== "string") return { ok: false, error: "no subject" };
      return { ok: true, subject: payload.sub };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "verify failed" };
    }
  }
}

export const SESSION_TTL_SECONDS = SESSION_TTL_S;

// The result of provisioning the first self-host admin (S2 will gate the call site).
export interface CreateLocalAdminResult {
  workspaceId: string;
  userId: string;
  authSubjectId: string;
}

/**
 * Thrown by createLocalAdmin when called with requireFirstOperator:true and a User already exists
 * INSIDE the serialized transaction (sec-1). The bootstrap handler maps this to a 410
 * already_configured. It is a typed sentinel (not a generic Error) so the handler can distinguish
 * "lost the first-operator race" from any other failure.
 */
export class AlreadyConfiguredError extends Error {
  constructor(message = "An operator already exists; the instance is already configured.") {
    super(message);
    this.name = "AlreadyConfiguredError";
  }
}

// A fixed 64-bit (bigint) transaction advisory-lock key namespaced to the first-operator BOOTSTRAP
// provision (sec-1). DISTINCT from the migration lock 4272026 (scripts/advisory-lock.mjs): a setup
// must never block on, or be blocked by, a migration. The digits read 4=database / 27=bootstrap /
// 2027=arbitrary-stable, a memorable constant well within pg's signed int8 advisory-key range.
// pg_advisory_xact_lock(<key>) serializes concurrent first-operator setups: the second caller blocks
// on this lock until the first transaction commits, then re-checks user.count() and sees the new
// operator, so it throws AlreadyConfiguredError instead of provisioning a SECOND operator (the
// User.email column is not unique and authSubjectId is fresh per call, so the in-txn re-check is the
// only thing that makes the latch atomic).
const BOOTSTRAP_PROVISION_LOCK_KEY = 4272027n;

/**
 * Provision the self-host first admin: a Workspace + an OWNER User (subject `local:<uuid>`) + the
 * User's LocalCredential (argon2id hash, never plaintext). Atomic in a single transaction so a
 * partial provision can never leave a User without its credential (or vice versa).
 *
 * SECURITY (S1 scope, plan section "Scope & boundaries"): this is an INTERNAL seam only. No route
 * calls it in S1; the hardened bootstrap surface (one-time token + first-admin gating) is S2. It is
 * exported solely for S2 and for tests, so a self-host instance never ships a default admin.
 *
 * `requireFirstOperator` (sec-1, the bootstrap path): when true, the transaction first takes a
 * Postgres TRANSACTION advisory lock (pg_advisory_xact_lock) and re-checks `User` count INSIDE the
 * lock; if any User already exists it throws AlreadyConfiguredError instead of creating a second
 * operator. This serializes concurrent valid-token setups so EXACTLY ONE wins (the rest 410). The
 * default (false) keeps the plain provision used by S1/S7 and tests.
 *
 * The password is hashed OUTSIDE the transaction (argon2 is CPU-bound; keep the DB txn short).
 */
export async function createLocalAdmin(
  prisma: PrismaClient,
  params: {
    email: string;
    password: string;
    workspaceName: string;
    requireFirstOperator?: boolean;
  },
): Promise<CreateLocalAdminResult> {
  const { password, workspaceName, requireFirstOperator } = params;
  // Normalize the stored email identically to the login path (trim + lowercase) so the persisted
  // handle matches the normalized lookup in routes/auth/local-login.ts (sec-2). Without this a
  // login with the canonical-cased address would miss a mixed-case stored handle.
  const email = params.email.trim().toLowerCase();
  const passwordHash = await hashPassword(password);
  const authSubjectId = `local:${randomUUID()}`;

  return prisma.$transaction(async (tx) => {
    if (requireFirstOperator) {
      // sec-1: serialize concurrent first-operator setups. Take the transaction advisory lock, then
      // re-check the latch INSIDE the lock + transaction so a second concurrent setup blocks here
      // until the first commits, then sees the operator and aborts (no second operator is created).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${BOOTSTRAP_PROVISION_LOCK_KEY})`;
      const existing = await tx.user.count();
      if (existing > 0) {
        throw new AlreadyConfiguredError();
      }
    }
    const workspace = await tx.workspace.create({ data: { name: workspaceName } });
    const user = await tx.user.create({
      data: {
        workspaceId: workspace.id,
        authSubjectId,
        email,
        role: "OWNER",
      },
    });
    await tx.localCredential.create({
      data: { userId: user.id, email, passwordHash },
    });
    return { workspaceId: workspace.id, userId: user.id, authSubjectId };
  });
}
