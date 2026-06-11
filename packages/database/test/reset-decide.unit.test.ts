// Guard logic for the deploy-time hard reset (prisma/reset-hard.ts). The reset is destructive (drops
// the public + pgboss schemas), so the decision to act is the safety-critical part: it must be a no-op
// unless explicitly armed with a token, and must NOT re-wipe once a given token has been consumed (so a
// stale env var left set across deploys cannot repeatedly destroy data). Changing the token re-arms it.
// No em dashes (CLAUDE.md).

import { describe, expect, it } from "vitest";
import { decideReset } from "../prisma/reset-hard.js";

describe("decideReset", () => {
  it("skips when no token is set (the normal-boot no-op)", () => {
    expect(decideReset("", false)).toEqual({ reset: false, reason: "no-token" });
    expect(decideReset("   ", false)).toEqual({ reset: false, reason: "no-token" });
  });

  it("arms a reset when a token is set and not yet consumed", () => {
    expect(decideReset("reset-2026-06-10", false)).toEqual({ reset: true, reason: "armed" });
  });

  it("does NOT re-wipe when the token has already been consumed (stale env var safety)", () => {
    expect(decideReset("reset-2026-06-10", true)).toEqual({ reset: false, reason: "already-consumed" });
  });
});
