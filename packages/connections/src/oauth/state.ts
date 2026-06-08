// HMAC-signed CSRF state token for the Google-OAuth round-trip. Lifted from the predecessor
// agent-configuration-service email/oauth/state.ts, with two adaptations:
//   - The Next `ResponseCookie` type is replaced by @fastify/cookie's CookieSerializeOptions, so
//     the cookie helper is consumable by the Fastify routes without a Next dependency. The lib
//     stays framework-free apart from this single type-only import.
//   - Signed with a dedicated OAUTH_STATE_SECRET (NOT INTERNAL_API_SECRET), so the OAuth state
//     signing key rotates independently of any internal-API auth secret.
//
// The state payload carries workspaceId (NOT predecessor's workerId; ConnectAI has no worker entity). The
// connection attaches at the workspace level. The wire format is `<base64url(json)>.<base64url(
// hmac)>` so the callback splits + verifies in a single string op. The callback MUST treat a null
// return as "reject this round-trip" rather than re-deriving a workspaceId from anything else.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { CookieSerializeOptions } from "@fastify/cookie";

export const OAUTH_STATE_COOKIE = "oauth_state";
export const OAUTH_COOKIE_MAX_AGE_SECONDS = 10 * 60;
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1_000;

export type OAuthStatePayload = {
  workspaceId: string;
  returnTo: string;
  /** Provider key (e.g. 'gmail', 'google-calendar'). */
  provider: string;
  /** Issued-at epoch ms. Used to expire stale state tokens. */
  ts: number;
  /** Random nonce to defend against replay. */
  nonce: string;
};

// os-2 (stateless nonce, replay protection at MVP): the `nonce` here is NOT enforced against a
// server-side used-nonce store. Replay protection at MVP rests on two other properties:
//   1. The signed state lives in an httpOnly oauth_state cookie (not readable by page JS) and the
//      callback requires byte-equality between the cookie and the query `state`, so an attacker who
//      cannot read the cookie cannot forge a matching round-trip.
//   2. Google's authorization_code is single-use: a replayed callback re-presents a code Google has
//      already consumed, and the token exchange fails.
// FOLLOW-UP: add a server-side used-nonce store (mark a nonce consumed on first successful callback,
// reject any later round-trip that re-presents it) for defense-in-depth against cookie theft.

function getSigningSecret(): string {
  const raw = process.env["OAUTH_STATE_SECRET"];
  if (!raw) {
    throw new Error(
      "OAUTH_STATE_SECRET is not configured; required to sign OAuth state tokens",
    );
  }
  return raw;
}

function sign(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function createOAuthStatePayload(input: {
  workspaceId: string;
  returnTo: string;
  provider: string;
}): OAuthStatePayload {
  return {
    workspaceId: input.workspaceId,
    returnTo: input.returnTo,
    provider: input.provider,
    ts: Date.now(),
    nonce: randomBytes(16).toString("base64url"),
  };
}

/**
 * Encode + sign the state payload. Wire format `<base64url(json)>.<base64url(hmac)>`.
 */
export function signOAuthState(
  payload: OAuthStatePayload,
  secret = getSigningSecret(),
): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const tag = sign(body, secret);
  return `${body}.${tag}`;
}

/**
 * Verify + decode an OAuth state token. Returns null on any structural / signature / freshness
 * failure. Callers MUST treat null as "reject this round-trip".
 */
export function verifyOAuthState(
  token: string | undefined | null,
  options: { secret?: string; nowMs?: number } = {},
): OAuthStatePayload | null {
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot < 1) return null;

  const body = token.slice(0, dot);
  const tag = token.slice(dot + 1);

  let secret: string;
  try {
    secret = options.secret ?? getSigningSecret();
  } catch {
    return null;
  }

  const expected = sign(body, secret);
  if (expected.length !== tag.length) return null;
  try {
    const matches = timingSafeEqual(Buffer.from(expected), Buffer.from(tag));
    if (!matches) return null;
  } catch {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    typeof (parsed as { workspaceId?: unknown }).workspaceId !== "string" ||
    typeof (parsed as { returnTo?: unknown }).returnTo !== "string" ||
    typeof (parsed as { provider?: unknown }).provider !== "string" ||
    typeof (parsed as { ts?: unknown }).ts !== "number" ||
    typeof (parsed as { nonce?: unknown }).nonce !== "string"
  ) {
    return null;
  }

  const payload = parsed as OAuthStatePayload;

  const now = options.nowMs ?? Date.now();
  if (now - payload.ts > OAUTH_STATE_TTL_MS) return null;
  // Reject far-future tokens (clock skew / forged ts) so a bad actor cannot stretch the TTL by
  // setting `ts` ahead.
  if (payload.ts - now > 60 * 1_000) return null;

  return payload;
}

/**
 * Cookie options for the oauth_state cookie. path '/' is an invariant: the cookie MUST survive the
 * Google round-trip back to /oauth/<provider>/callback. The value is HMAC-signed and double-checked
 * against the query state on the callback side, so the broad path does not relax the security model.
 */
export function oauthStateCookieOptions(): CookieSerializeOptions {
  return {
    httpOnly: true,
    secure: process.env["NODE_ENV"] === "production",
    sameSite: "lax",
    path: "/",
    maxAge: OAUTH_COOKIE_MAX_AGE_SECONDS,
  };
}
