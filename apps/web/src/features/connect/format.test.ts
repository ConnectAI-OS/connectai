import { describe, it, expect } from "vitest";

import { when, expiryNote } from "@/features/connect/format";

describe("connect/format", () => {
  it("when() renders 'never' for null and a locale string otherwise", () => {
    expect(when(null)).toBe("never");
    expect(when("2026-01-02T03:04:05Z")).toBe(new Date("2026-01-02T03:04:05Z").toLocaleString());
  });

  it("expiryNote() distinguishes no-expiry, expired, and future expiry", () => {
    expect(expiryNote(null)).toBe("no expiry");
    // A clearly-past date reads as expired.
    expect(expiryNote("2000-01-01T00:00:00Z")).toBe("expired");
    // A clearly-future date reads as 'expires <date>'.
    const future = "2999-01-01T00:00:00Z";
    expect(expiryNote(future)).toBe(`expires ${when(future)}`);
  });
});
