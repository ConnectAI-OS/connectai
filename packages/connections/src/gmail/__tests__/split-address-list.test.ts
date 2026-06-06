import { describe, it, expect } from "vitest";
import { splitAddressList } from "../thread.js";

// splitAddressList splits an RFC-5322 address-list header into individual addresses, splitting only
// on commas that are OUTSIDE angle brackets AND outside double-quoted display names. The values are
// transient PII consumed only by the per-person hash; they are never durable (database rules section 2).
describe("splitAddressList", () => {
  it("returns [] for null / empty", () => {
    expect(splitAddressList(null)).toEqual([]);
    expect(splitAddressList("")).toEqual([]);
  });

  it("splits a simple comma-separated list", () => {
    expect(splitAddressList("a@x.com, b@y.com")).toEqual(["a@x.com", "b@y.com"]);
  });

  it("does not split on commas inside angle brackets", () => {
    // The address inside <...> is never torn apart even if it contained a comma.
    expect(splitAddressList("Alpha <a@b.com>, Other <c@d.com>")).toEqual([
      "Alpha <a@b.com>",
      "Other <c@d.com>",
    ]);
  });

  it("does NOT split on a comma inside a QUOTED display name (RFC-5322)", () => {
    // "Doe, Jane" <jane@a.com> must yield ONE participant, not a spurious extra.
    const result = splitAddressList('"Doe, Jane" <jane@a.com>');
    expect(result).toEqual(['"Doe, Jane" <jane@a.com>']);
    expect(result).toHaveLength(1);
  });

  it("handles a quoted-comma display name alongside another address", () => {
    const result = splitAddressList('"Doe, Jane" <jane@a.com>, Bob <bob@b.com>');
    expect(result).toEqual(['"Doe, Jane" <jane@a.com>', "Bob <bob@b.com>"]);
    expect(result).toHaveLength(2);
  });
});
