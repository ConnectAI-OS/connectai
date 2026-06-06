// validateDcrRequest + isValidRedirectUri: RFC 7591 registration validation.

import { describe, expect, it } from "vitest";
import {
  validateDcrRequest,
  isValidRedirectUri,
  MAX_REDIRECT_URIS,
  MAX_REDIRECT_URI_LEN,
  MAX_CLIENT_NAME_LEN,
} from "../../../src/routes/mcp/oauth/register.js";

const gen = (): string => "mcp_test";

describe("isValidRedirectUri", () => {
  it("accepts https and http-on-loopback, rejects everything else", () => {
    expect(isValidRedirectUri("https://app.example/cb")).toBe(true);
    expect(isValidRedirectUri("http://localhost:6274/cb")).toBe(true);
    expect(isValidRedirectUri("http://127.0.0.1:5173/cb")).toBe(true);
    expect(isValidRedirectUri("http://evil.example/cb")).toBe(false);
    expect(isValidRedirectUri("ftp://x/cb")).toBe(false);
    expect(isValidRedirectUri("not a url")).toBe(false);
  });

  it("is not fooled by a loopback-looking host embedded in userinfo or a subdomain", () => {
    // hostname is evil.example / 127.0.0.1.evil.example, not loopback.
    expect(isValidRedirectUri("http://localhost@evil.example/cb")).toBe(false);
    expect(isValidRedirectUri("http://127.0.0.1.evil.example/cb")).toBe(false);
    expect(isValidRedirectUri("javascript:alert(1)")).toBe(false);
  });
});

describe("validateDcrRequest", () => {
  it("accepts a minimal valid request and assigns a client id + default grants", () => {
    const v = validateDcrRequest({ redirect_uris: ["https://app.example/cb"] }, gen);
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.record.clientId).toBe("mcp_test");
    expect(v.record.redirectUris).toEqual(["https://app.example/cb"]);
    expect(v.record.grantTypes).toEqual(["authorization_code", "refresh_token"]);
    expect(v.record.clientName).toBeNull();
  });

  it("keeps client_name when present", () => {
    const v = validateDcrRequest(
      { redirect_uris: ["https://a/cb"], client_name: "Claude Desktop" },
      gen,
    );
    expect(v.ok && v.record.clientName).toBe("Claude Desktop");
  });

  it("rejects a non-object body", () => {
    expect(validateDcrRequest("nope", gen)).toMatchObject({ ok: false, error: "invalid_client_metadata" });
    expect(validateDcrRequest(null, gen)).toMatchObject({ ok: false });
  });

  it("rejects missing / empty redirect_uris", () => {
    expect(validateDcrRequest({}, gen)).toMatchObject({ ok: false, error: "invalid_redirect_uri" });
    expect(validateDcrRequest({ redirect_uris: [] }, gen)).toMatchObject({
      ok: false,
      error: "invalid_redirect_uri",
    });
  });

  it("rejects a non-string or non-https/loopback redirect_uri", () => {
    expect(validateDcrRequest({ redirect_uris: [42] }, gen)).toMatchObject({ ok: false });
    expect(validateDcrRequest({ redirect_uris: ["http://evil.example/cb"] }, gen)).toMatchObject({
      ok: false,
      error: "invalid_redirect_uri",
    });
  });

  it("rejects too many redirect_uris", () => {
    const many = Array.from({ length: MAX_REDIRECT_URIS + 1 }, (_, i) => `https://a/${i}`);
    expect(validateDcrRequest({ redirect_uris: many }, gen)).toMatchObject({
      ok: false,
      error: "invalid_redirect_uri",
    });
  });

  it("rejects an over-long redirect_uri or client_name", () => {
    const longUri = `https://a/${"x".repeat(MAX_REDIRECT_URI_LEN)}`;
    expect(validateDcrRequest({ redirect_uris: [longUri] }, gen)).toMatchObject({
      ok: false,
      error: "invalid_redirect_uri",
    });
    expect(
      validateDcrRequest(
        { redirect_uris: ["https://a/cb"], client_name: "x".repeat(MAX_CLIENT_NAME_LEN + 1) },
        gen,
      ),
    ).toMatchObject({ ok: false, error: "invalid_client_metadata" });
  });

  it("rejects unsupported grant_types and accepts the allowed subset", () => {
    expect(
      validateDcrRequest({ redirect_uris: ["https://a/cb"], grant_types: ["password"] }, gen),
    ).toMatchObject({ ok: false, error: "invalid_client_metadata" });

    const ok = validateDcrRequest(
      { redirect_uris: ["https://a/cb"], grant_types: ["authorization_code"] },
      gen,
    );
    expect(ok.ok && ok.record.grantTypes).toEqual(["authorization_code"]);
  });
});
