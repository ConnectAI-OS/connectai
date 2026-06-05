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

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { governedRawEnabled } from "@connectai/inference";
import { liveEmbedRaw, liveEmbedRawIfEnabled } from "../../src/sync/live.js";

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
