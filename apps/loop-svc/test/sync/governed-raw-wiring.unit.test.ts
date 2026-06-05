// GOVERNED-RAW live-write WIRING test (S2 FIX-1, fail-closed).
//
// The S2 reviewers found the PRODUCTION loop never wired embedRaw, so the live loop wrote NO durable
// raw (the integration test injected a stub directly, bypassing the real composition root). These
// tests pin the composition: the live raw embedder is included in the effects bundle ONLY when
// COBRAIN_GOVERNED_RAW is "1"/"true", and is undefined otherwise (fail-closed). A test must fail if
// someone removes the wiring again.
//
// This is the COMPOSITION-level assertion (over governedRawEnabled() + liveEmbedRawIfEnabled(), the
// exact functions handlers.resolveEffects uses to decide inclusion). The write-path-with-embedRaw
// assertion lives in the governed-raw-ingest integration test.
//
// No em dashes (CLAUDE.md).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { governedRawEnabled } from "@connectai/inference";
import { liveEmbedRaw, liveEmbedRawIfEnabled, buildLiveSyncEffects } from "../../src/sync/live.js";
import { resolveEffects } from "../../src/handlers.js";

// Mock ONLY buildLiveSyncEffects (the DB-touching dependency) so resolveEffects runs hermetically;
// liveEmbedRawIfEnabled stays REAL so the env flag genuinely drives it through the real call site.
// This makes the test fail if someone deletes the flag-gated embedRaw spread in resolveEffects.
vi.mock("../../src/sync/live.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/sync/live.js")>();
  return { ...actual, buildLiveSyncEffects: vi.fn() };
});

const FLAG = "COBRAIN_GOVERNED_RAW";

describe("governed-raw flag (fail-closed)", () => {
  let prior: string | undefined;
  beforeEach(() => {
    prior = process.env[FLAG];
    delete process.env[FLAG];
  });
  afterEach(() => {
    if (prior === undefined) delete process.env[FLAG];
    else process.env[FLAG] = prior;
  });

  it("defaults OFF when the flag is absent", () => {
    delete process.env[FLAG];
    expect(governedRawEnabled()).toBe(false);
  });

  it.each(["1", "true", "TRUE", "True", " true ", " 1 "])(
    "is ON for the explicit opt-in value %j",
    (value) => {
      process.env[FLAG] = value;
      expect(governedRawEnabled()).toBe(true);
    },
  );

  it.each(["0", "false", "", "yes", "on", "2", "enabled", "off"])(
    "is OFF (fail-closed) for non-opt-in value %j",
    (value) => {
      process.env[FLAG] = value;
      expect(governedRawEnabled()).toBe(false);
    },
  );
});

describe("liveEmbedRawIfEnabled (the composition gate handlers.resolveEffects uses)", () => {
  let prior: string | undefined;
  beforeEach(() => {
    prior = process.env[FLAG];
  });
  afterEach(() => {
    if (prior === undefined) delete process.env[FLAG];
    else process.env[FLAG] = prior;
  });

  it("includes the live raw embedder in the effects when the flag is ON", () => {
    process.env[FLAG] = "1";
    const embedRaw = liveEmbedRawIfEnabled();
    expect(embedRaw).toBeDefined();
    // It is exactly the live raw embedder (the real capability, not a stub).
    expect(embedRaw).toBe(liveEmbedRaw);
    // And the effects bundle, composed the way handlers.resolveEffects does, carries it.
    const effects = { ...(embedRaw ? { embedRaw } : {}) };
    expect("embedRaw" in effects).toBe(true);
  });

  it("leaves embedRaw undefined (derived-only) when the flag is OFF / absent", () => {
    delete process.env[FLAG];
    const embedRaw = liveEmbedRawIfEnabled();
    expect(embedRaw).toBeUndefined();
    // The effects bundle, composed the way handlers.resolveEffects does, omits embedRaw entirely, so
    // ingestGmailBrain takes the derived-only path (no Chunk.rawText written).
    const effects = { ...(embedRaw ? { embedRaw } : {}) };
    expect("embedRaw" in effects).toBe(false);
  });
});

// Drive the REAL composition root (handlers.resolveEffects), not a re-implemented spread. This is the
// regression guard the prior review asked for: if someone deletes the flag-gated embedRaw spread in
// resolveEffects, these assertions fail. buildLiveSyncEffects is mocked so no DB is needed.
describe("resolveEffects (real composition root) threads embedRaw under the flag", () => {
  let prior: string | undefined;
  beforeEach(() => {
    prior = process.env[FLAG];
    vi.mocked(buildLiveSyncEffects).mockResolvedValue({
      ok: true,
      data: { read: {} as never, sinks: {} as never },
    } as never);
  });
  afterEach(() => {
    if (prior === undefined) delete process.env[FLAG];
    else process.env[FLAG] = prior;
    vi.clearAllMocks();
  });

  it("includes embedRaw in the resolved effects when the flag is ON", async () => {
    process.env[FLAG] = "1";
    const effects = await resolveEffects({} as never, "ws-1", "conn-1");
    expect(effects).not.toBeNull();
    expect("embedRaw" in (effects as object)).toBe(true);
    expect(effects?.embedRaw).toBe(liveEmbedRaw);
  });

  it("omits embedRaw from the resolved effects when the flag is OFF (derived-only)", async () => {
    delete process.env[FLAG];
    const effects = await resolveEffects({} as never, "ws-1", "conn-1");
    expect(effects).not.toBeNull();
    expect("embedRaw" in (effects as object)).toBe(false);
  });
});
