/**
 * Runtime API-base resolution tests (CON-130 §5: prebuilt-image console seam).
 *
 * A prebuilt console image bakes VITE_API_BASE_URL at build time and cannot rebuild
 * it per boot, so its entrypoint writes `/config.js` setting
 * `window.__CONNECTAI_CONFIG__.apiBaseUrl` at container start. `resolveApiBaseUrl`
 * must PREFER that runtime value over the baked default, ignore a blank one, and
 * normalize a trailing slash. These pin that precedence so the seam keeps working.
 *
 * No em dashes (CLAUDE.md).
 */

import { describe, it, expect, afterEach } from "vitest";

import { resolveApiBaseUrl } from "@/services/api";

// In the jsdom test env import.meta.env.VITE_API_BASE_URL is unset, so the baked
// fallback is the localhost default. That is the v1 build-from-source / dev posture.
const BAKED_DEFAULT = "http://localhost:4000";

afterEach(() => {
  // Never leak a stubbed runtime config into the next test (or the rest of the suite).
  delete (window as { __CONNECTAI_CONFIG__?: unknown }).__CONNECTAI_CONFIG__;
});

describe("resolveApiBaseUrl (CON-130 runtime seam)", () => {
  it("falls back to the baked/default base when no runtime config is present", () => {
    expect(resolveApiBaseUrl()).toBe(BAKED_DEFAULT);
  });

  it("falls back to the baked/default base when /config.js is an empty no-op", () => {
    // The shipped public/config.js sets an empty object; that must NOT clobber.
    window.__CONNECTAI_CONFIG__ = {};
    expect(resolveApiBaseUrl()).toBe(BAKED_DEFAULT);
  });

  it("ignores a blank/whitespace runtime apiBaseUrl", () => {
    window.__CONNECTAI_CONFIG__ = { apiBaseUrl: "   " };
    expect(resolveApiBaseUrl()).toBe(BAKED_DEFAULT);
  });

  it("prefers a runtime-injected apiBaseUrl over the baked default", () => {
    window.__CONNECTAI_CONFIG__ = { apiBaseUrl: "https://brain.example.com" };
    expect(resolveApiBaseUrl()).toBe("https://brain.example.com");
  });

  it("normalizes a trailing slash on the runtime value", () => {
    window.__CONNECTAI_CONFIG__ = { apiBaseUrl: "https://brain.example.com/" };
    expect(resolveApiBaseUrl()).toBe("https://brain.example.com");
  });
});
