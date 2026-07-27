// api facade unit tests: the breadcrumb narrowing, including the permalink
// scheme allowlist (http/https only; javascript:, data:, and relative or
// malformed values are dropped). No em dashes (CLAUDE.md).
import { describe, it, expect } from "vitest";

import { toGraphBreadcrumb } from "@/features/graph/api";

describe("toGraphBreadcrumb", () => {
  it("narrows a well-formed breadcrumb, keeping an https permalink", () => {
    expect(
      toGraphBreadcrumb({
        provider: "gmail",
        externalId: "msg-9",
        permalink: "https://mail.example/thread/9",
      }),
    ).toEqual({
      provider: "gmail",
      externalId: "msg-9",
      permalink: "https://mail.example/thread/9",
    });
    expect(
      toGraphBreadcrumb({
        provider: "gmail",
        externalId: "msg-9",
        permalink: "http://mail.example/thread/9",
      })?.permalink,
    ).toBe("http://mail.example/thread/9");
  });

  it("returns null for non-objects and missing provider/externalId", () => {
    expect(toGraphBreadcrumb(null)).toBeNull();
    expect(toGraphBreadcrumb("https://x.example")).toBeNull();
    expect(toGraphBreadcrumb({ provider: "gmail" })).toBeNull();
    expect(toGraphBreadcrumb({ externalId: "msg-9" })).toBeNull();
  });

  it("omits the permalink when absent or not a string", () => {
    expect(toGraphBreadcrumb({ provider: "gmail", externalId: "msg-9" })?.permalink).toBeUndefined();
    expect(
      toGraphBreadcrumb({ provider: "gmail", externalId: "msg-9", permalink: 7 })?.permalink,
    ).toBeUndefined();
  });

  it("drops javascript: and data: permalinks (rendered as an href)", () => {
    const js = toGraphBreadcrumb({
      provider: "gmail",
      externalId: "msg-9",
      permalink: "javascript:alert(1)",
    });
    expect(js).toEqual({ provider: "gmail", externalId: "msg-9", permalink: undefined });
    const data = toGraphBreadcrumb({
      provider: "gmail",
      externalId: "msg-9",
      permalink: "data:text/html,<script>alert(1)</script>",
    });
    expect(data?.permalink).toBeUndefined();
  });

  it("drops relative and malformed permalinks", () => {
    expect(
      toGraphBreadcrumb({ provider: "gmail", externalId: "msg-9", permalink: "/thread/9" })
        ?.permalink,
    ).toBeUndefined();
    expect(
      toGraphBreadcrumb({ provider: "gmail", externalId: "msg-9", permalink: "not a url" })
        ?.permalink,
    ).toBeUndefined();
  });
});
