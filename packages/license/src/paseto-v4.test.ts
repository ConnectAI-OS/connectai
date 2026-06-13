import { describe, it, expect } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { signV4Public, verifyV4Public, pae, base64UrlEncode, base64UrlDecode } from "./paseto-v4.js";

describe("PASETO v4.public verify", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");

  it("round-trips a signed message (no footer)", () => {
    const token = signV4Public(JSON.stringify({ data: "hello" }), privateKey);
    expect(token.startsWith("v4.public.")).toBe(true);
    const res = verifyV4Public(token, publicKey);
    expect(res.ok).toBe(true);
    if (res.ok) expect(JSON.parse(res.payload).data).toBe("hello");
  });

  it("round-trips with an authenticated footer", () => {
    const token = signV4Public("msg", privateKey, JSON.stringify({ kid: "k1" }));
    const res = verifyV4Public(token, publicKey);
    expect(res.ok).toBe(true);
    if (res.ok) expect(JSON.parse(res.footer).kid).toBe("k1");
  });

  it("rejects a tampered payload", () => {
    const token = signV4Public("original", privateKey);
    // flip a character in the payload segment
    const parts = token.split(".");
    const decoded = base64UrlDecode(parts[2])!;
    decoded[0] ^= 0xff;
    const tampered = `v4.public.${base64UrlEncode(decoded)}`;
    const res = verifyV4Public(tampered, publicKey);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("bad_signature");
  });

  it("rejects a token signed by a different key", () => {
    const other = generateKeyPairSync("ed25519");
    const token = signV4Public("msg", other.privateKey);
    const res = verifyV4Public(token, publicKey);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("bad_signature");
  });

  it("rejects a footer swap (footer is part of the signature)", () => {
    const token = signV4Public("msg", privateKey, JSON.stringify({ kid: "k1" }));
    const parts = token.split(".");
    parts[3] = base64UrlEncode(Buffer.from(JSON.stringify({ kid: "evil" })));
    const res = verifyV4Public(parts.join("."), publicKey);
    expect(res.ok).toBe(false);
  });

  describe("structurally rejects alg-confusion / downgrade attempts", () => {
    const valid = signV4Public("msg", privateKey);
    const body = valid.split(".").slice(2).join(".");

    it.each([
      ["v2.public header", `v2.public.${body}`],
      ["v4.local header", `v4.local.${body}`],
      ["jwt alg:none shape", "eyJhbGciOiJub25lIn0.eyJkYXRhIjoieCJ9."],
      ["bare none", "none"],
      ["empty", ""],
      ["wrong purpose", `v4.secret.${body}`],
    ])("rejects %s", (_label, token) => {
      const res = verifyV4Public(token, publicKey);
      expect(res.ok).toBe(false);
    });
  });

  it("rejects a payload shorter than a signature", () => {
    const tooShort = `v4.public.${base64UrlEncode(Buffer.alloc(10))}`;
    const res = verifyV4Public(tooShort, publicKey);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("too_short");
  });
});

describe("PAE encoding", () => {
  it("encodes the empty list as LE64(0)", () => {
    expect(pae([]).equals(Buffer.from([0, 0, 0, 0, 0, 0, 0, 0]))).toBe(true);
  });

  it("encodes one empty piece as LE64(1) || LE64(0)", () => {
    const expected = Buffer.from([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(pae([Buffer.alloc(0)]).equals(expected)).toBe(true);
  });
});
