// TimeContext: the MCP-edge timezone layer. timezone + as_of_local are model-facing
// params used ONLY for display localization and for anchoring relative-date defaults;
// they NEVER replace the server-bound ctx.now / ctx.actor (security invariant).

import { describe, expect, it } from "vitest";
import {
  isValidTimeZone,
  resolveTimeContext,
  localDate,
  localizeIso,
} from "../../src/routes/mcp/time-context.js";

const serverNow = new Date("2026-06-19T12:00:00.000Z");

describe("isValidTimeZone", () => {
  it("accepts a real IANA zone and rejects junk", () => {
    expect(isValidTimeZone("America/New_York")).toBe(true);
    expect(isValidTimeZone("Europe/London")).toBe(true);
    expect(isValidTimeZone("Not/AZone")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
  });
});

describe("resolveTimeContext", () => {
  it("neither param: UTC fallback, effectiveNow is the server clock (byte-identical to today)", () => {
    const tc = resolveTimeContext({}, serverNow);
    expect(tc.timezone).toBeUndefined();
    expect(tc.effectiveNow).toBe(serverNow);
  });
  it("valid timezone, no as_of_local: tz kept, effectiveNow stays the server clock", () => {
    const tc = resolveTimeContext({ timezone: "America/Chicago" }, serverNow);
    expect(tc.timezone).toBe("America/Chicago");
    expect(tc.effectiveNow).toBe(serverNow);
  });
  it("valid as_of_local, no timezone: effectiveNow comes from as_of_local", () => {
    const tc = resolveTimeContext({ as_of_local: "2026-06-19T09:00:00-04:00" }, serverNow);
    expect(tc.timezone).toBeUndefined();
    expect(tc.effectiveNow.toISOString()).toBe("2026-06-19T13:00:00.000Z");
  });
  it("invalid timezone is dropped (treated as absent), never throws", () => {
    const tc = resolveTimeContext({ timezone: "Mars/Phobos" }, serverNow);
    expect(tc.timezone).toBeUndefined();
    expect(tc.effectiveNow).toBe(serverNow);
  });
  it("invalid as_of_local falls back to the server clock, never throws", () => {
    const tc = resolveTimeContext({ as_of_local: "not-a-date" }, serverNow);
    expect(tc.effectiveNow).toBe(serverNow);
  });
  it("rejects an offset-less as_of_local (its contract is offset-bearing) and falls back to the server clock", () => {
    // Without an offset the instant is ambiguous, so honor the documented contract:
    // fall back to the server clock rather than silently anchoring to a wrong instant.
    expect(resolveTimeContext({ as_of_local: "2026-06-19T09:00:00" }, serverNow).effectiveNow).toBe(serverNow);
    expect(resolveTimeContext({ as_of_local: "2026-06-19" }, serverNow).effectiveNow).toBe(serverNow);
    // Z and explicit offsets are accepted.
    expect(resolveTimeContext({ as_of_local: "2026-06-19T13:00:00Z" }, serverNow).effectiveNow.toISOString()).toBe(
      "2026-06-19T13:00:00.000Z",
    );
    expect(resolveTimeContext({ as_of_local: "2026-06-19T09:00:00-04:00" }, serverNow).effectiveNow.toISOString()).toBe(
      "2026-06-19T13:00:00.000Z",
    );
  });
});

describe("localDate", () => {
  it("returns the LOCAL calendar date in the tz (can differ from the UTC date)", () => {
    // 02:00Z on the 20th is still the 19th in New York (UTC-4 in May).
    expect(localDate("2026-05-20T02:00:00.000Z", "America/New_York")).toBe("2026-05-19");
  });
  it("falls back to the UTC date when no tz is supplied", () => {
    expect(localDate("2026-05-20T10:00:00.000Z")).toBe("2026-05-20");
  });
});

describe("localizeIso", () => {
  it("renders a localized display string in the tz (different from the UTC ISO)", () => {
    const out = localizeIso("2026-05-20T10:00:00.000Z", "America/New_York");
    expect(out).not.toBe("2026-05-20T10:00:00.000Z");
    expect(out).toContain("2026-05-20");
    expect(out).toContain("06:00"); // 10:00Z = 06:00 EDT
  });
  it("renders local midnight as 00:00, never 24:00 (hourCycle h23)", () => {
    // 04:00Z = 00:00 EDT in New York.
    const out = localizeIso("2026-05-20T04:00:00.000Z", "America/New_York");
    expect(out).toContain("00:00");
    expect(out).not.toContain("24:00");
  });
  it("passes through the UTC ISO when no tz is supplied", () => {
    expect(localizeIso("2026-05-20T10:00:00.000Z")).toBe("2026-05-20T10:00:00.000Z");
  });
});
