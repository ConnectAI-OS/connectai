// PASETO v4.public (Ed25519) — minimal, dependency-free verify + sign.
//
// Implemented against the PASETO spec (paseto.io, draft-paseto-04) using only
// `node:crypto`. Rationale (CON-34 design §2, CTO confirmation #1): a self-host
// instance verifies licenses OFFLINE inside a customer image, so the verifier
// must carry no network dependency and ideally no third-party crypto code. v4
// fixes the cipher suite (Ed25519) — there is NO `alg` header — which makes the
// JWT `alg:none` / alg-confusion downgrade class structurally impossible. The
// header below is checked byte-for-byte before any signature work.
//
// SECURITY REVIEW (CON-48 binding condition 2): this module is the trust anchor
// and is a hard pre-merge SecurityEngineer-review gate. Cross-check the PAE
// encoding and header handling against the reference implementation and the
// official v4.public test vectors during that pass.

import { createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify, type KeyObject } from "node:crypto";

const V4_PUBLIC_HEADER = "v4.public.";
const ED25519_SIG_BYTES = 64;

export type PasetoVerifyResult =
  | { ok: true; payload: string; footer: string }
  | { ok: false; reason: PasetoVerifyError };

export type PasetoVerifyError =
  | "malformed" // not a well-formed `v.p.payload[.footer]` token
  | "wrong_header" // not exactly `v4.public.` (kills alg-confusion / downgrade)
  | "bad_base64" // payload/footer not valid base64url
  | "too_short" // decoded payload smaller than an Ed25519 signature
  | "bad_signature"; // Ed25519 verification failed

// ---------- base64url (no padding), RFC 4648 §5 ----------

export function base64UrlEncode(data: Buffer | Uint8Array): string {
  return Buffer.from(data).toString("base64url");
}

/** Strict-ish base64url decode. Returns null on clearly invalid input. */
export function base64UrlDecode(s: string): Buffer | null {
  if (/[^A-Za-z0-9_-]/.test(s)) return null;
  try {
    return Buffer.from(s, "base64url");
  } catch {
    return null;
  }
}

// ---------- PAE: pre-authentication encoding (PASETO spec) ----------

/** 64-bit unsigned little-endian, with the high bit cleared (PASETO LE64). */
function le64(n: number): Buffer {
  const buf = Buffer.alloc(8);
  let value = BigInt(n);
  for (let i = 0; i < 8; i++) {
    if (i === 7) value &= 0x7fn; // clear the top bit per spec
    buf[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return buf;
}

/** PAE([p0, p1, ...]) = LE64(count) || LE64(len(pi)) || pi ... */
export function pae(pieces: Buffer[]): Buffer {
  const out = [le64(pieces.length)];
  for (const p of pieces) {
    out.push(le64(p.length), p);
  }
  return Buffer.concat(out);
}

// ---------- Ed25519 key helpers (raw 32-byte keys <-> KeyObject) ----------

/** Build an Ed25519 public KeyObject from a raw 32-byte key (base64url). */
export function publicKeyFromRaw(rawBase64Url: string): KeyObject | null {
  const raw = base64UrlDecode(rawBase64Url);
  if (!raw || raw.length !== 32) return null;
  try {
    return createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: base64UrlEncode(raw) },
      format: "jwk",
    });
  } catch {
    return null;
  }
}

/** Build an Ed25519 private KeyObject from a raw 32-byte seed + 32-byte public key. */
export function privateKeyFromRaw(seedBase64Url: string, publicBase64Url: string): KeyObject | null {
  const seed = base64UrlDecode(seedBase64Url);
  const pub = base64UrlDecode(publicBase64Url);
  if (!seed || seed.length !== 32 || !pub || pub.length !== 32) return null;
  try {
    return createPrivateKey({
      key: { kty: "OKP", crv: "Ed25519", d: base64UrlEncode(seed), x: base64UrlEncode(pub) },
      format: "jwk",
    });
  } catch {
    return null;
  }
}

// ---------- verify ----------

/**
 * Verify a `v4.public` token against an Ed25519 public key.
 *
 * Does signature + structural verification ONLY. Expiry/grace/tier are state
 * concerns evaluated separately (a signed-but-expired token still verifies).
 */
export function verifyV4Public(
  token: string,
  publicKey: KeyObject,
  implicitAssertion = "",
): PasetoVerifyResult {
  if (typeof token !== "string" || !token.startsWith(V4_PUBLIC_HEADER)) {
    // Reject anything that is not exactly v4.public.* before doing any work.
    return { ok: false, reason: token.startsWith("v") && token.includes(".") ? "wrong_header" : "malformed" };
  }

  const parts = token.split(".");
  if (parts.length < 3 || parts.length > 4) return { ok: false, reason: "malformed" };
  const [version, purpose, b64Payload, b64Footer] = parts;
  if (version !== "v4" || purpose !== "public") return { ok: false, reason: "wrong_header" };

  const decoded = base64UrlDecode(b64Payload);
  if (!decoded) return { ok: false, reason: "bad_base64" };
  if (decoded.length <= ED25519_SIG_BYTES) return { ok: false, reason: "too_short" };

  let footer: Buffer = Buffer.alloc(0);
  if (b64Footer !== undefined) {
    const f = base64UrlDecode(b64Footer);
    if (!f) return { ok: false, reason: "bad_base64" };
    footer = f;
  }

  const message = decoded.subarray(0, decoded.length - ED25519_SIG_BYTES);
  const signature = decoded.subarray(decoded.length - ED25519_SIG_BYTES);

  const m2 = pae([
    Buffer.from(V4_PUBLIC_HEADER, "utf8"),
    message,
    footer,
    Buffer.from(implicitAssertion, "utf8"),
  ]);

  let valid = false;
  try {
    valid = cryptoVerify(null, m2, publicKey, signature);
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: "bad_signature" };

  return { ok: true, payload: message.toString("utf8"), footer: footer.toString("utf8") };
}

// ---------- sign (issuer-side / test helper) ----------
//
// The production signing key lives only in ConnectAI's offline license-issuer,
// never in a deployed instance (CON-34 design §3). This helper exists so the
// issuer and the offline tests can produce real tokens; instances only verify.

export function signV4Public(payload: string, privateKey: KeyObject, footer = "", implicitAssertion = ""): string {
  const message = Buffer.from(payload, "utf8");
  const footerBuf = Buffer.from(footer, "utf8");
  const m2 = pae([
    Buffer.from(V4_PUBLIC_HEADER, "utf8"),
    message,
    footerBuf,
    Buffer.from(implicitAssertion, "utf8"),
  ]);
  const signature = cryptoSign(null, m2, privateKey);
  const body = base64UrlEncode(Buffer.concat([message, signature]));
  const token = V4_PUBLIC_HEADER + body;
  return footer ? `${token}.${base64UrlEncode(footerBuf)}` : token;
}
