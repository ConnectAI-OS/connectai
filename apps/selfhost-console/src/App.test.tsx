/**
 * Route table tests (S6 verification, REQ-U5 / C-4):
 *   - /login is public; the operator sections (setup/health/connections/ask/
 *     settings) are guarded under RequireAuth.
 *   - there is NO marketing, pricing, signup, or billing route anywhere.
 *
 * Asserts against the exported `routes` table (the router contract) rather than a
 * rendered tree, so the proof is structural and stable.
 *
 * No em dashes (CLAUDE.md).
 */
import { describe, it, expect } from "vitest";

import { routes } from "@/App";

// Flatten every path that appears anywhere in the route tree.
function collectPaths(
  table: { path?: string; index?: boolean; children?: unknown[] }[],
): string[] {
  const out: string[] = [];
  for (const r of table) {
    if (r.path) out.push(r.path);
    if (r.index) out.push("(index)");
    if (Array.isArray(r.children)) {
      out.push(
        ...collectPaths(r.children as { path?: string; index?: boolean; children?: unknown[] }[]),
      );
    }
  }
  return out;
}

describe("console route table", () => {
  const paths = collectPaths(routes);

  it("exposes the public login + setup wizard and the guarded operator sections", () => {
    // S7: /login and /setup are PUBLIC (the first-run wizard must be reachable on an
    // unconfigured instance with no operator); the operator sections stay guarded.
    expect(paths).toContain("/login");
    expect(paths).toContain("/setup");
    for (const p of ["health", "connections", "ask", "agents", "settings", "license"]) {
      expect(paths).toContain(p);
    }
    // An index route lands the authed operator.
    expect(paths).toContain("(index)");
  });

  it("has NO marketing / billing / signup routes (REQ-U5)", () => {
    const forbidden = [
      "marketing",
      "pricing",
      "billing",
      "signup",
      "blog",
      "checkout",
      "upgrade",
      "plans",
    ];
    for (const term of forbidden) {
      expect(
        paths.some((p) => p.toLowerCase().includes(term)),
        `route table must not contain a "${term}" route`,
      ).toBe(false);
    }
  });

  it("guards the operator sections behind RequireAuth", () => {
    // The guarded group is the route object with no `path` and children but is not
    // the catch-all. Find it and assert the operator sections live under it.
    const guarded = routes.find(
      (r) => !("path" in r) && Array.isArray((r as { children?: unknown[] }).children),
    ) as { children: { path?: string; index?: boolean }[] } | undefined;
    expect(guarded).toBeDefined();
    const guardedPaths = (guarded?.children ?? []).map((c) => c.path ?? (c.index ? "(index)" : ""));
    expect(guardedPaths).toEqual(
      expect.arrayContaining(["(index)", "health", "connections", "ask", "agents", "settings", "license"]),
    );
    // /setup is deliberately NOT guarded (the public first-run wizard, S7).
    expect(guardedPaths).not.toContain("setup");
  });
});
