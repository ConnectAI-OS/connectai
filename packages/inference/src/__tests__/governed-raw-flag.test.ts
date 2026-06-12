// CON-12: the governed-raw at-rest posture flags. governedRawEnabled() is the opt-out kill-switch
// (default ON); atRestEncryptionAttested() is the fail-closed opt-in attestation (default OFF) that the
// non-founder-onboarding gate consumes. No em dashes (CLAUDE.md).

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  governedRawEnabled,
  atRestEncryptionAttested,
  governedRawSafeForNonFounderLiveAccounts,
  describeGovernedRawAtRestPosture,
} from "../governed-raw-flag.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("governedRawEnabled (opt-out kill-switch, default ON)", () => {
  it("defaults to true when unset", () => {
    vi.stubEnv("COBRAIN_GOVERNED_RAW", undefined as unknown as string);
    expect(governedRawEnabled()).toBe(true);
  });

  it.each(["0", "false", "off", "FALSE", " Off "])("disables on %j", (v) => {
    vi.stubEnv("COBRAIN_GOVERNED_RAW", v);
    expect(governedRawEnabled()).toBe(false);
  });

  it.each(["1", "true", "on", "anything"])("stays on for %j", (v) => {
    vi.stubEnv("COBRAIN_GOVERNED_RAW", v);
    expect(governedRawEnabled()).toBe(true);
  });
});

describe("atRestEncryptionAttested (fail-closed opt-in, default OFF)", () => {
  it("defaults to false when unset", () => {
    vi.stubEnv("COBRAIN_GOVERNED_RAW_AT_REST_ATTESTED", undefined as unknown as string);
    expect(atRestEncryptionAttested()).toBe(false);
  });

  it.each(["1", "true", "on", "yes", "TRUE", " On "])("is attested for %j", (v) => {
    vi.stubEnv("COBRAIN_GOVERNED_RAW_AT_REST_ATTESTED", v);
    expect(atRestEncryptionAttested()).toBe(true);
  });

  it.each(["0", "false", "off", "no", "maybe", ""])("stays un-attested for %j", (v) => {
    vi.stubEnv("COBRAIN_GOVERNED_RAW_AT_REST_ATTESTED", v);
    expect(atRestEncryptionAttested()).toBe(false);
  });
});

describe("governedRawSafeForNonFounderLiveAccounts (the CON-12 enforcement predicate)", () => {
  it("UNSAFE: governed-raw ON + un-attested (the founder-dogfooding default)", () => {
    vi.stubEnv("COBRAIN_GOVERNED_RAW", undefined as unknown as string);
    vi.stubEnv("COBRAIN_GOVERNED_RAW_AT_REST_ATTESTED", undefined as unknown as string);
    expect(governedRawSafeForNonFounderLiveAccounts()).toBe(false);
  });

  it("SAFE: governed-raw ON + at-rest attested", () => {
    vi.stubEnv("COBRAIN_GOVERNED_RAW", "true");
    vi.stubEnv("COBRAIN_GOVERNED_RAW_AT_REST_ATTESTED", "true");
    expect(governedRawSafeForNonFounderLiveAccounts()).toBe(true);
  });

  it("SAFE: durable-raw writes disabled (no plaintext raw persisted), regardless of attestation", () => {
    vi.stubEnv("COBRAIN_GOVERNED_RAW", "off");
    vi.stubEnv("COBRAIN_GOVERNED_RAW_AT_REST_ATTESTED", undefined as unknown as string);
    expect(governedRawSafeForNonFounderLiveAccounts()).toBe(true);
  });
});

describe("describeGovernedRawAtRestPosture", () => {
  it("flags PLAINTEXT founder-only when ON + un-attested", () => {
    vi.stubEnv("COBRAIN_GOVERNED_RAW", undefined as unknown as string);
    vi.stubEnv("COBRAIN_GOVERNED_RAW_AT_REST_ATTESTED", undefined as unknown as string);
    const s = describeGovernedRawAtRestPosture();
    expect(s).toMatch(/PLAINTEXT/);
    expect(s).toMatch(/FOUNDER-ONLY/);
    expect(s).toMatch(/CON-12/);
  });

  it("reports ATTESTED when ON + attested", () => {
    vi.stubEnv("COBRAIN_GOVERNED_RAW", "true");
    vi.stubEnv("COBRAIN_GOVERNED_RAW_AT_REST_ATTESTED", "true");
    expect(describeGovernedRawAtRestPosture()).toMatch(/ATTESTED/);
  });

  it("reports DISABLED when kill-switch is off", () => {
    vi.stubEnv("COBRAIN_GOVERNED_RAW", "off");
    expect(describeGovernedRawAtRestPosture()).toMatch(/DISABLED/);
  });
});
