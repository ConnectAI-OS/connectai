// Unit: the entitlement truth table. isWorkspaceEntitled is the single predicate
// both the API gate and the loop use, so its mapping is load-bearing. Hermetic:
// a fake prisma stub returns a chosen Subscription row (or null); no DB.

import { describe, expect, it } from "vitest";
import { isWorkspaceEntitled, ENTITLED_STATUSES } from "../src/entitlement.js";
import type { PrismaClient } from "../src/generated/prisma/index.js";

// This suite asserts the per-status truth table, which only applies when billing
// is ON. With the kill-switch off (default), isWorkspaceEntitled is always true.
process.env["BILLING_ENABLED"] = "true";

function prismaWith(status: string | null): PrismaClient {
  return {
    subscription: {
      findUnique: async () => (status === null ? null : { status }),
    },
  } as unknown as PrismaClient;
}

describe("isWorkspaceEntitled truth table", () => {
  const cases: Array<[string | null, boolean]> = [
    ["active", true],
    ["trialing", true],
    ["past_due", false],
    ["canceled", false],
    ["incomplete", false],
    ["unpaid", false],
    ["paused", false],
    [null, false], // brand-new workspace: no Subscription row
  ];

  for (const [status, expected] of cases) {
    it(`${status ?? "no subscription"} -> ${expected ? "entitled" : "blocked"}`, async () => {
      const entitled = await isWorkspaceEntitled(prismaWith(status), "wsp-1");
      expect(entitled).toBe(expected);
    });
  }

  it("ENTITLED_STATUSES is exactly { active, trialing }", () => {
    expect([...ENTITLED_STATUSES].sort()).toEqual(["active", "trialing"]);
  });
});
