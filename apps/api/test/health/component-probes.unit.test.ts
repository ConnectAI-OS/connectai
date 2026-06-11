// S4 (TASK-4) unit tests for the REAL component probe builders.
//
// These cover the cheap, non-token, self-host-respecting reachability logic for the
// inference probe (the one with a privacy constraint), the vault not-found == ok
// carve-out, and the migrations pending/failed counting. The probes take injected
// seams (a fetch function, a readSecret, a raw-query runner) so no live dependency is
// touched.
//
// No em dashes (CLAUDE.md).

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  probeVault,
  probeInference,
  probeMigrations,
} from "../../src/application/services/health/component-health.js";

const ENV_KEYS = [
  "COBRAIN_DEPLOYMENT_MODE",
  "COBRAIN_INFERENCE_PROVIDER",
  "OLLAMA_BASE_URL",
  "BYO_INFERENCE_BASE_URL",
];
const saved: Record<string, string | undefined> = {};
for (const k of ENV_KEYS) saved[k] = process.env[k];

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.restoreAllMocks();
});

describe("probeVault", () => {
  it("treats a healthy read as reachable (ok)", async () => {
    const readSecret = vi.fn(async () => "ignored-value");
    await expect(probeVault({ readSecret })).resolves.toBeUndefined();
    expect(readSecret).toHaveBeenCalledOnce();
  });

  it("treats a not-found secret as reachable-but-empty (ok, NOT down)", async () => {
    const readSecret = vi.fn(async () => {
      throw new Error("Secret not found: cobrain_health_probe");
    });
    // Resolves (does not throw): not-found means the vault answered, just empty.
    await expect(probeVault({ readSecret })).resolves.toBeUndefined();
  });

  it("propagates a transport/connection error (so the component flips to down)", async () => {
    const readSecret = vi.fn(async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:8080");
    });
    await expect(probeVault({ readSecret })).rejects.toThrow(/ECONNREFUSED/);
  });

  it("never returns a secret value (the resolve value is void)", async () => {
    const readSecret = vi.fn(async () => "super-secret");
    const result = await probeVault({ readSecret });
    expect(result).toBeUndefined();
  });
});

describe("probeInference", () => {
  it("local ollama: pings /api/tags and reports reachable when 200", async () => {
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
    const fetchFn = vi.fn(async () => ({ ok: true, status: 200 }) as Response);
    const r = await probeInference({ fetchFn });
    expect(r.mode).toBe("local");
    expect(r.reachable).toBe(true);
    const url = String(fetchFn.mock.calls[0]?.[0]);
    expect(url).toContain("/api/tags");
    // Cheap GET, no generate.
    expect(url).not.toContain("/generate");
  });

  it("local ollama: reports unreachable with a named cause when the ping throws", async () => {
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
    const fetchFn = vi.fn(async () => {
      throw new Error("fetch failed: ECONNREFUSED");
    });
    const r = await probeInference({ fetchFn });
    expect(r.mode).toBe("local");
    expect(r.reachable).toBe(false);
    expect(r.detail).toContain("ECONNREFUSED");
  });

  it("byo: pings the operator base URL /models, never ConnectAI's gateway", async () => {
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "selfhost";
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "byo";
    process.env["BYO_INFERENCE_BASE_URL"] = "https://litellm.internal/v1";
    const fetchFn = vi.fn(async () => ({ ok: true, status: 200 }) as Response);
    const r = await probeInference({ fetchFn });
    expect(r.mode).toBe("byo");
    expect(r.reachable).toBe(true);
    const url = String(fetchFn.mock.calls[0]?.[0]);
    expect(url).toContain("litellm.internal");
    expect(url).not.toContain("ai-gateway.vercel.sh");
  });

  it("hosted (cloud): reports the mode WITHOUT any outbound ping (never calls the gateway)", async () => {
    delete process.env["COBRAIN_DEPLOYMENT_MODE"]; // cloud
    delete process.env["COBRAIN_INFERENCE_PROVIDER"]; // gateway
    const fetchFn = vi.fn(async () => ({ ok: true, status: 200 }) as Response);
    const r = await probeInference({ fetchFn });
    expect(r.mode).toBe("hosted");
    expect(r.reachable).toBe(true);
    // The hosted/gateway path is NEVER pinged (no token spend, no gateway call).
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe("probeMigrations", () => {
  it("reports zero pending / zero failed when all migrations are applied", async () => {
    const queryRaw = vi.fn(async () => [{ pending: 0n, failed: 0n }]);
    const r = await probeMigrations({ queryRaw });
    expect(r.pending).toBe(0);
    expect(r.failed).toBe(0);
  });

  it("counts a pending (unfinished) migration", async () => {
    const queryRaw = vi.fn(async () => [{ pending: 1n, failed: 0n }]);
    const r = await probeMigrations({ queryRaw });
    expect(r.pending).toBe(1);
    expect(r.failed).toBe(0);
  });

  it("counts a failed (rolled-back) migration", async () => {
    const queryRaw = vi.fn(async () => [{ pending: 0n, failed: 2n }]);
    const r = await probeMigrations({ queryRaw });
    expect(r.failed).toBe(2);
  });

  it("propagates a missing migrations table (never-migrated) as a throw", async () => {
    const queryRaw = vi.fn(async () => {
      throw new Error('relation "_prisma_migrations" does not exist');
    });
    await expect(probeMigrations({ queryRaw })).rejects.toThrow(/_prisma_migrations/);
  });
});
