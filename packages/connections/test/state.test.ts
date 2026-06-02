import { describe, it, expect } from "vitest";
import {
  createOAuthStatePayload,
  signOAuthState,
  verifyOAuthState,
  OAUTH_STATE_TTL_MS,
} from "../src/oauth/state.js";

const SECRET = "test-oauth-state-secret";

describe("oauth state codec", () => {
  it("round-trips sign + verify", () => {
    const payload = createOAuthStatePayload({
      workspaceId: "ws_1",
      returnTo: "/connections",
      provider: "gmail",
    });
    const token = signOAuthState(payload, SECRET);
    const decoded = verifyOAuthState(token, { secret: SECRET });
    expect(decoded).not.toBeNull();
    expect(decoded?.workspaceId).toBe("ws_1");
    expect(decoded?.returnTo).toBe("/connections");
    expect(decoded?.provider).toBe("gmail");
    expect(decoded?.nonce).toBe(payload.nonce);
  });

  it("carries workspaceId (not workerId) and a fresh nonce each mint", () => {
    const a = createOAuthStatePayload({
      workspaceId: "ws_1",
      returnTo: "/x",
      provider: "gmail",
    });
    const b = createOAuthStatePayload({
      workspaceId: "ws_1",
      returnTo: "/x",
      provider: "gmail",
    });
    expect(a.nonce).not.toBe(b.nonce);
    expect("workerId" in a).toBe(false);
  });

  it("returns null on a tampered payload body (signature mismatch)", () => {
    const token = signOAuthState(
      createOAuthStatePayload({
        workspaceId: "ws_1",
        returnTo: "/x",
        provider: "gmail",
      }),
      SECRET,
    );
    const [body, tag] = token.split(".");
    // Tamper the body: flip a char. The tag no longer matches.
    const tamperedBody = body.slice(0, -1) + (body.endsWith("A") ? "B" : "A");
    expect(verifyOAuthState(`${tamperedBody}.${tag}`, { secret: SECRET })).toBeNull();
  });

  it("returns null on a tampered tag", () => {
    const token = signOAuthState(
      createOAuthStatePayload({
        workspaceId: "ws_1",
        returnTo: "/x",
        provider: "gmail",
      }),
      SECRET,
    );
    const [body, tag] = token.split(".");
    const tamperedTag = tag.slice(0, -1) + (tag.endsWith("A") ? "B" : "A");
    expect(verifyOAuthState(`${body}.${tamperedTag}`, { secret: SECRET })).toBeNull();
  });

  it("returns null under a different secret", () => {
    const token = signOAuthState(
      createOAuthStatePayload({
        workspaceId: "ws_1",
        returnTo: "/x",
        provider: "gmail",
      }),
      SECRET,
    );
    expect(verifyOAuthState(token, { secret: "wrong-secret" })).toBeNull();
  });

  it("returns null for an expired ts (older than the TTL)", () => {
    const payload = createOAuthStatePayload({
      workspaceId: "ws_1",
      returnTo: "/x",
      provider: "gmail",
    });
    const token = signOAuthState(payload, SECRET);
    // now = ts + TTL + 1s -> expired.
    const future = payload.ts + OAUTH_STATE_TTL_MS + 1_000;
    expect(verifyOAuthState(token, { secret: SECRET, nowMs: future })).toBeNull();
  });

  it("returns null for a far-future ts (clock skew / forged ts)", () => {
    const payload = createOAuthStatePayload({
      workspaceId: "ws_1",
      returnTo: "/x",
      provider: "gmail",
    });
    const token = signOAuthState(payload, SECRET);
    // now = ts - 2 minutes -> the ts is >60s in the future relative to now.
    const past = payload.ts - 2 * 60 * 1_000;
    expect(verifyOAuthState(token, { secret: SECRET, nowMs: past })).toBeNull();
  });

  it("returns null for empty / malformed tokens", () => {
    expect(verifyOAuthState(undefined, { secret: SECRET })).toBeNull();
    expect(verifyOAuthState(null, { secret: SECRET })).toBeNull();
    expect(verifyOAuthState("", { secret: SECRET })).toBeNull();
    expect(verifyOAuthState("nodot", { secret: SECRET })).toBeNull();
    expect(verifyOAuthState(".onlytag", { secret: SECRET })).toBeNull();
  });

  it("getSigningSecret throws when OAUTH_STATE_SECRET is unset (sign path)", () => {
    const prev = process.env["OAUTH_STATE_SECRET"];
    delete process.env["OAUTH_STATE_SECRET"];
    try {
      expect(() =>
        signOAuthState(
          createOAuthStatePayload({
            workspaceId: "ws_1",
            returnTo: "/x",
            provider: "gmail",
          }),
        ),
      ).toThrow(/OAUTH_STATE_SECRET/);
      // verify with no secret + unset env -> null (swallowed), not a throw.
      expect(verifyOAuthState("a.b")).toBeNull();
    } finally {
      if (prev !== undefined) process.env["OAUTH_STATE_SECRET"] = prev;
    }
  });
});
