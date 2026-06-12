// RETRY-ON-TRANSIENT wiring tests for the sync.connection / sync.backfill effect build.
//
// THE BUG: a fresh connect immediately enqueues a cold-start sync.connection, but if that job runs in
// the brief window before the provider account is READY (a race right after the OAuth callback), the
// effect build fails with an account-not-ready / credential-not-readable code. resolveEffects used to
// swallow EVERY build failure as `null`, and the handler's `if (!effects) return;` then COMPLETED the
// job as a success, so pg-boss never applied its retry policy and recovery silently fell back to the
// next */15 sync.tick (up to 15 minutes later). That defeats the immediate-sync guarantee.
//
// THE CONTRACT pinned here:
//   1. resolveEffects THROWS on a transient (account/credential-not-ready) code so the pg-boss job
//      fails and is retried with backoff. It returns `null` (logged no-op) only for a TERMINAL code.
//   2. The sync.connection HANDLER actually propagates that throw to pg-boss (does not catch-and-
//      swallow it), and returns normally on the terminal no-op. This is the end-to-end guarantee the
//      fix exists for: a future try/catch around resolveEffects would silently restore the bug.
//
// buildLiveSyncEffects / claimConnection / the replica are mocked so no DB or pg-boss is needed.
// The transient codes are the EXACT codes the two account lookups in the build path emit:
//   - SYNC_NO_READY_GMAIL_ACCOUNT / SYNC_NO_READY_PROVIDER_ACCOUNT (live.ts, first lookup)
//   - PROVIDER_ACCOUNT_NOT_FOUND / PROVIDER_ACCOUNT_NOT_READY / PROVIDER_CREDENTIAL_UNREADABLE
//     (server-connectors.ts resolveAccountSecret, the connector factory's second lookup)
// UNSUPPORTED_PROVIDER (resolve-live-connector.ts) is the representative TERMINAL code.
//
// No em dashes (CLAUDE.md).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type PgBoss from "pg-boss";
import { buildLiveSyncEffects } from "../../src/sync/live.js";
import { QUEUE_SYNC_CONNECTION } from "../../src/pgboss.js";
import { registerHandlers, resolveEffects } from "../../src/handlers.js";
import type { LoopOrchestrator } from "../../src/loop/index.js";

vi.mock("../../src/sync/live.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/sync/live.js")>();
  return { ...actual, buildLiveSyncEffects: vi.fn() };
});

// Mock the claim CAS + the replica so the handler reaches resolveEffects without a DB. claimConnection
// succeeds (so we get past the single-flight gate); releaseConnection is a no-op; getReplica returns a
// real registry with headroom so concurrency.begin() admits the job.
vi.mock("../../src/sync/claim.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/sync/claim.js")>();
  return {
    ...actual,
    claimConnection: vi.fn(async () => ({ ok: true, data: { connectionId: "conn-1" } })),
    releaseConnection: vi.fn(async () => undefined),
  };
});
vi.mock("../../src/sync/registry.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/sync/registry.js")>();
  return { ...actual, getReplica: () => actual.makeReplica({ cap: 10 }) };
});

const FLAG = "COBRAIN_GOVERNED_RAW";

// Every transient build-failure code: a sync job hitting one of these MUST retry, not no-op.
const TRANSIENT_CODES = [
  "SYNC_NO_READY_GMAIL_ACCOUNT",
  "SYNC_NO_READY_PROVIDER_ACCOUNT",
  "PROVIDER_ACCOUNT_NOT_READY",
  "PROVIDER_ACCOUNT_NOT_FOUND",
  "PROVIDER_CREDENTIAL_UNREADABLE",
];
// A real terminal code buildLiveSyncEffects can return (an unwired connector): must stay a no-op.
const TERMINAL_CODE = "UNSUPPORTED_PROVIDER";

function mockBuildFailure(code: string): void {
  vi.mocked(buildLiveSyncEffects).mockResolvedValue({
    ok: false,
    error: { code, message: `mock ${code}`, statusHint: 412 },
  } as never);
}

// File-scope lifecycle (vitest applies top-level hooks to every describe): isolate the governed-raw
// flag and reset mocks between cases.
let priorFlag: string | undefined;
beforeEach(() => {
  priorFlag = process.env[FLAG];
  delete process.env[FLAG];
});
afterEach(() => {
  if (priorFlag === undefined) delete process.env[FLAG];
  else process.env[FLAG] = priorFlag;
  vi.clearAllMocks();
});

describe("resolveEffects classifies transient vs terminal build failures", () => {
  it.each(TRANSIENT_CODES)(
    "THROWS on transient %s (carrying the code) so pg-boss retries instead of completing the job",
    async (code) => {
      mockBuildFailure(code);
      await expect(resolveEffects({} as never, "ws-1", "conn-1")).rejects.toThrow(code);
    },
  );

  it("returns null (no-op) AND logs a warn for a TERMINAL build failure", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mockBuildFailure(TERMINAL_CODE);

    const effects = await resolveEffects({} as never, "ws-1", "conn-1");

    expect(effects).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining(TERMINAL_CODE));
    warnSpy.mockRestore();
  });
});

// END-TO-END propagation: register the real sync.connection worker against a fake boss that captures
// the callback, then invoke it. This proves the handler does NOT catch-and-swallow the throw (so
// pg-boss sees a failed job and applies JOB_RETRY_POLICY), and that a terminal code resolves cleanly.
function captureHandlers(): {
  boss: PgBoss;
  handlers: Map<string, (jobs: unknown) => Promise<unknown>>;
} {
  const handlers = new Map<string, (jobs: unknown) => Promise<unknown>>();
  const boss = {
    work: (name: string, handler: (jobs: unknown) => Promise<unknown>) => {
      handlers.set(name, handler);
    },
    send: async () => undefined,
  } as unknown as PgBoss;
  return { boss, handlers };
}

// A no-op LoopOrchestrator stub: these tests fail BEFORE the sync success path that fires the loop's
// new_data trigger, so onNewData is never reached; the stub just satisfies the 3-arg signature.
const loopStub = { onNewData: async () => undefined } as unknown as LoopOrchestrator;

function syncConnectionHandler(): (jobs: unknown) => Promise<unknown> {
  const { boss, handlers } = captureHandlers();
  registerHandlers(boss, {} as never, loopStub);
  const handler = handlers.get(QUEUE_SYNC_CONNECTION);
  if (!handler) throw new Error("sync.connection handler was not registered");
  return handler;
}

const COLD_START_JOB = [
  { data: { workspaceId: "ws-1", connectionId: "conn-1", phase: "COLD_START_RECENT" } },
];

describe("sync.connection handler propagates the resolveEffects throw to pg-boss", () => {
  it.each(TRANSIENT_CODES)(
    "REJECTS (job fails -> pg-boss retries) when the build fails with transient %s",
    async (code) => {
      mockBuildFailure(code);
      const handler = syncConnectionHandler();
      await expect(handler(COLD_START_JOB)).rejects.toThrow(code);
    },
  );

  it("RESOLVES (job completes as a no-op) when the build fails with a TERMINAL code", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mockBuildFailure(TERMINAL_CODE);
    const handler = syncConnectionHandler();
    await expect(handler(COLD_START_JOB)).resolves.not.toThrow();
  });
});
