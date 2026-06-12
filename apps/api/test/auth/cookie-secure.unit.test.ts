// Unit: cookieSecure() decides the __session cookie's Secure attribute from the deployment scheme,
// not the Firebase emulator flag alone (cor-3 / test-1). Secure must be TRUE on an https origin
// (so a real production self-host sets it) and FALSE on plain http (so an http self-host does not
// silently drop the session). Pins the production/https posture positively (test-1). No em dashes.

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const ENV_KEYS = ["COOKIE_SECURE", "PUBLIC_BASE_URL", "FIREBASE_AUTH_EMULATOR_HOST"] as const;
const prev: Record<string, string | undefined> = {};

const { cookieSecure } = await import("../../src/auth/cookie-secure.js");

beforeEach(() => {
  for (const k of ENV_KEYS) {
    prev[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (prev[k] === undefined) delete process.env[k];
    else process.env[k] = prev[k];
  }
});

describe("cookieSecure", () => {
  it("test-1: emulator unset + PUBLIC_BASE_URL https -> Secure (true)", () => {
    process.env["PUBLIC_BASE_URL"] = "https://selfhost.example.com";
    expect(cookieSecure()).toBe(true);
  });

  it("cor-3: PUBLIC_BASE_URL http -> NOT Secure (false), so an http self-host keeps its session", () => {
    process.env["PUBLIC_BASE_URL"] = "http://192.168.1.10:8080";
    expect(cookieSecure()).toBe(false);
  });

  it("COOKIE_SECURE override wins over the scheme (operator terminates TLS upstream)", () => {
    process.env["PUBLIC_BASE_URL"] = "http://internal:8080";
    process.env["COOKIE_SECURE"] = "true";
    expect(cookieSecure()).toBe(true);

    process.env["PUBLIC_BASE_URL"] = "https://internal";
    process.env["COOKIE_SECURE"] = "false";
    expect(cookieSecure()).toBe(false);
  });

  it("fallback (no PUBLIC_BASE_URL): Secure when the emulator is unset", () => {
    expect(cookieSecure()).toBe(true);
  });

  it("fallback (no PUBLIC_BASE_URL): NOT Secure when the Firebase emulator is set (dev/test http)", () => {
    process.env["FIREBASE_AUTH_EMULATOR_HOST"] = "127.0.0.1:9099";
    expect(cookieSecure()).toBe(false);
  });

  it("a malformed PUBLIC_BASE_URL falls back to the emulator-aware default (no throw)", () => {
    process.env["PUBLIC_BASE_URL"] = "not a url";
    expect(cookieSecure()).toBe(true);
    process.env["FIREBASE_AUTH_EMULATOR_HOST"] = "127.0.0.1:9099";
    expect(cookieSecure()).toBe(false);
  });
});
