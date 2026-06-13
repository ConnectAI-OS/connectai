// Official PASETO v4.public known-answer tests (KATs).
//
// CON-48 binding condition 2 / the CTO crypto gate: the hand-rolled verifier
// MUST be cross-checked against the official PASETO test vectors, not only our
// own round-trip. Round-trip tests prove sign and verify AGREE; they cannot
// catch a shared PAE/encoding bug present in both. These vectors come from the
// canonical paseto-standard/test-vectors `v4.json` and pin our implementation
// to the spec byte-for-byte.
//
// Vectors: https://github.com/paseto-standard/test-vectors (v4.json, 4-S-*).
// Ed25519 signing is deterministic, so the sign-side KATs reproduce the exact
// published token bytes — any deviation in PAE, header, or base64url surfaces.

import { describe, it, expect } from "vitest";
import {
  verifyV4Public,
  signV4Public,
  publicKeyFromRaw,
  privateKeyFromRaw,
} from "./paseto-v4.js";

// 64-byte Ed25519 secret key from the vectors = 32-byte seed || 32-byte public.
const SECRET_KEY_HEX =
  "b4cbfb43df4ce210727d953e4a713307fa19bb7d9f85041438d9e11b942a3774" +
  "1eb9dbbbbc047c03fd70604e0071f0987e16b28b757225c11f00415d0e20b1a2";
const PUBLIC_KEY_HEX =
  "1eb9dbbbbc047c03fd70604e0071f0987e16b28b757225c11f00415d0e20b1a2";

const hexToB64Url = (hex: string): string => Buffer.from(hex, "hex").toString("base64url");

const seedB64Url = hexToB64Url(SECRET_KEY_HEX.slice(0, 64)); // first 32 bytes
const pubB64Url = hexToB64Url(PUBLIC_KEY_HEX);

const PAYLOAD = '{"data":"this is a signed message","exp":"2022-01-01T00:00:00+00:00"}';

// From v4.json.
const VECTORS = {
  "4-S-1": {
    token:
      "v4.public.eyJkYXRhIjoidGhpcyBpcyBhIHNpZ25lZCBtZXNzYWdlIiwiZXhwIjoiMjAyMi0wMS0wMVQwMDowMDowMCswMDowMCJ9bg_XBBzds8lTZShVlwwKSgeKpLT3yukTw6JUz3W4h_ExsQV-P0V54zemZDcAxFaSeef1QlXEFtkqxT1ciiQEDA",
    footer: "",
    implicit: "",
  },
  "4-S-2": {
    token:
      "v4.public.eyJkYXRhIjoidGhpcyBpcyBhIHNpZ25lZCBtZXNzYWdlIiwiZXhwIjoiMjAyMi0wMS0wMVQwMDowMDowMCswMDowMCJ9v3Jt8mx_TdM2ceTGoqwrh4yDFn0XsHvvV_D0DtwQxVrJEBMl0F2caAdgnpKlt4p7xBnx1HcO-SPo8FPp214HDw.eyJraWQiOiJ6VmhNaVBCUDlmUmYyc25FY1Q3Z0ZUaW9lQTlDT2NOeTlEZmdMMVc2MGhhTiJ9",
    footer: '{"kid":"zVhMiPBP9fRf2snEcT7gFTioeA9COcNy9DfgL1W60haN"}',
    implicit: "",
  },
  "4-S-3": {
    token:
      "v4.public.eyJkYXRhIjoidGhpcyBpcyBhIHNpZ25lZCBtZXNzYWdlIiwiZXhwIjoiMjAyMi0wMS0wMVQwMDowMDowMCswMDowMCJ9NPWciuD3d0o5eXJXG5pJy-DiVEoyPYWs1YSTwWHNJq6DZD3je5gf-0M4JR9ipdUSJbIovzmBECeaWmaqcaP0DQ.eyJraWQiOiJ6VmhNaVBCUDlmUmYyc25FY1Q3Z0ZUaW9lQTlDT2NOeTlEZmdMMVc2MGhhTiJ9",
    footer: '{"kid":"zVhMiPBP9fRf2snEcT7gFTioeA9COcNy9DfgL1W60haN"}',
    implicit: '{"test-vector":"4-S-3"}',
  },
} as const;

describe("PASETO v4.public official test vectors (KAT)", () => {
  const publicKey = publicKeyFromRaw(pubB64Url);
  const privateKey = privateKeyFromRaw(seedB64Url, pubB64Url);

  it("builds the keys from the raw vector material", () => {
    expect(publicKey).not.toBeNull();
    expect(privateKey).not.toBeNull();
  });

  it("verifies 4-S-1 (no footer, no implicit)", () => {
    const v = VECTORS["4-S-1"];
    const res = verifyV4Public(v.token, publicKey!, v.implicit);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.payload).toBe(PAYLOAD);
      expect(res.footer).toBe("");
    }
  });

  it("verifies 4-S-2 (authenticated footer, no implicit)", () => {
    const v = VECTORS["4-S-2"];
    const res = verifyV4Public(v.token, publicKey!, v.implicit);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.payload).toBe(PAYLOAD);
      expect(res.footer).toBe(v.footer);
    }
  });

  it("verifies 4-S-3 (footer + implicit assertion)", () => {
    const v = VECTORS["4-S-3"];
    const res = verifyV4Public(v.token, publicKey!, v.implicit);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.payload).toBe(PAYLOAD);
      expect(res.footer).toBe(v.footer);
    }
  });

  it("rejects 4-S-3 when the implicit assertion is omitted (binding is enforced)", () => {
    const v = VECTORS["4-S-3"];
    const res = verifyV4Public(v.token, publicKey!, ""); // wrong implicit
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("bad_signature");
  });

  it("rejects 4-S-1 under the wrong implicit assertion", () => {
    const v = VECTORS["4-S-1"];
    const res = verifyV4Public(v.token, publicKey!, '{"test-vector":"x"}');
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("bad_signature");
  });

  // Sign-side KATs: Ed25519 is deterministic, so re-signing the vector inputs
  // must reproduce the published token byte-for-byte. This is the strongest
  // spec-compliance check — it catches any PAE / encoding deviation.
  it.each([
    ["4-S-1", VECTORS["4-S-1"]],
    ["4-S-2", VECTORS["4-S-2"]],
    ["4-S-3", VECTORS["4-S-3"]],
  ] as const)("re-signs %s to the exact published token bytes", (_name, v) => {
    const token = signV4Public(PAYLOAD, privateKey!, v.footer, v.implicit);
    expect(token).toBe(v.token);
  });
});
