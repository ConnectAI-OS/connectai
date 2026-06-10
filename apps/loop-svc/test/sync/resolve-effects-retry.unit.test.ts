// RETRY-ON-TRANSIENT wiring test for resolveEffects (the sync.connection / sync.backfill effect build).
//
// THE BUG: a fresh connect immediately enqueues a cold-start sync.connection, but if that job runs in
// the brief window before the provider account is READY (a race right after the OAuth callback), the
// effect build fails with SYNC_NO_READY_GMAIL_ACCOUNT / SYNC_NO_READY_PROVIDER_ACCOUNT. resolveEffects
// used to swallow EVERY build failure as `null`, and the handler's `if (!effects) return;` then
// COMPLETED the job as a success, so pg-boss never applied its retry policy and recovery silently fell
// back to the next */15 sync.tick (up to 15 minutes later). That defeats the immediate-sync guarantee.
//
// THE CONTRACT pinned here: a TRANSIENT (account-not-ready) build failure must THROW so the job fails
// and pg-boss retries it with backoff (seconds). A TERMINAL build failure (e.g. an unwired connector,
// a config error that will not self-heal) must still return `null` so the handler no-ops instead of
// retry-storming. buildLiveSyncEffects is mocked so no DB is needed.
//
// No em dashes (CLAUDE.md).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildLiveSyncEffects } from "../../src/sync/live.js";
import { resolveEffects } from "../../src/handlers.js";

vi.mock("../../src/sync/live.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/sync/live.js")>();
  return { ...actual, buildLiveSyncEffects: vi.fn() };
});

const FLAG = "COBRAIN_GOVERNED_RAW";

function mockBuildFailure(code: string): void {
  vi.mocked(buildLiveSyncEffects).mockResolvedValue({
    ok: false,
    error: { code, message: `mock ${code}`, statusHint: 412 },
  } as never);
}

describe("resolveEffects retries transient account-not-ready failures", () => {
  let prior: string | undefined;
  beforeEach(() => {
    prior = process.env[FLAG];
    delete process.env[FLAG];
  });
  afterEach(() => {
    if (prior === undefined) delete process.env[FLAG];
    else process.env[FLAG] = prior;
    vi.clearAllMocks();
  });

  it.each(["SYNC_NO_READY_GMAIL_ACCOUNT", "SYNC_NO_READY_PROVIDER_ACCOUNT"])(
    "THROWS on transient %s so pg-boss retries instead of completing the job",
    async (code) => {
      mockBuildFailure(code);
      await expect(resolveEffects({} as never, "ws-1", "conn-1")).rejects.toThrow(code);
    },
  );

  it("returns null (no-op, no retry) for a TERMINAL build failure", async () => {
    mockBuildFailure("SYNC_CONNECTOR_NOT_WIRED");
    const effects = await resolveEffects({} as never, "ws-1", "conn-1");
    expect(effects).toBeNull();
  });
});
