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
import { resolveInferenceMode } from "@connectai/inference/deployment.js";

const ENV_KEYS = [
  "COBRAIN_DEPLOYMENT_MODE",
  "COBRAIN_INFERENCE_PROVIDER",
  "OLLAMA_BASE_URL",
  "BYO_INFERENCE_BASE_URL",
  "BYO_INFERENCE_API_KEY",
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

  it("cor-4: treats an Infisical-shaped 404 not-found (different message) as ok", async () => {
    // Production Infisical surfaces a missing secret as a structured 404 with a
    // message that is NOT "Secret not found". The probe must still read this as
    // reachable-but-empty (the probe key is never written), not permanently DOWN.
    const readSecret = vi.fn(async () => {
      const err = Object.assign(new Error("Resource not accessible"), {
        status: 404,
        name: "ForbiddenError",
      });
      throw err;
    });
    await expect(probeVault({ readSecret })).resolves.toBeUndefined();
  });

  it("cor-4: treats a structured NotFound error name (no 'not found' message) as ok", async () => {
    const readSecret = vi.fn(async () => {
      const err = Object.assign(new Error("the requested entity is absent"), {
        name: "SecretNotFoundError",
      });
      throw err;
    });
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

  it("test-4: byo sends the operator API key as a bearer auth header on the probe", async () => {
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "selfhost";
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "byo";
    process.env["BYO_INFERENCE_BASE_URL"] = "https://litellm.internal/v1";
    process.env["BYO_INFERENCE_API_KEY"] = "sk-operator-123";
    const fetchFn = vi.fn(async () => ({ ok: true, status: 200 }) as Response);
    await probeInference({ fetchFn });
    const init = fetchFn.mock.calls[0]?.[1] as RequestInit | undefined;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    // The probe authenticates the way dispatch does, so an auth-requiring endpoint
    // does not 401 and false-alarm.
    expect(headers["authorization"]).toBe("Bearer sk-operator-123");
  });

  it("test-4: byo refuses to probe a cleartext non-loopback base (https expectation, fetch NOT called)", async () => {
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "selfhost";
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "byo";
    process.env["BYO_INFERENCE_BASE_URL"] = "http://litellm.internal/v1"; // http, not loopback
    const fetchFn = vi.fn(async () => ({ ok: true, status: 200 }) as Response);
    const r = await probeInference({ fetchFn });
    expect(r.reachable).toBe(false);
    expect(r.detail).toContain("https");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("test-1: non-ok HTTP (503) reports reachable:false with 'HTTP 503' in the detail", async () => {
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
    const fetchFn = vi.fn(async () => ({ ok: false, status: 503 }) as Response);
    const r = await probeInference({ fetchFn });
    expect(r.reachable).toBe(false);
    expect(r.detail).toContain("HTTP 503");
  });

  it("test-3: byo with an empty base URL reports 'not configured' and does NOT call fetch", async () => {
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "selfhost";
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "byo";
    delete process.env["BYO_INFERENCE_BASE_URL"]; // selected but unconfigured
    const fetchFn = vi.fn(async () => ({ ok: true, status: 200 }) as Response);
    const r = await probeInference({ fetchFn });
    expect(r.mode).toBe("byo");
    expect(r.reachable).toBe(false);
    expect(r.detail).toContain("not configured");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("cor-2: non-canonical casing 'OLLAMA' resolves to hosted (matches strict dispatch), not pinged", async () => {
    // The strict dispatcher routes "OLLAMA" to the GATEWAY (fail-closed), so the probe
    // must report hosted, NOT a false ok:local. No outbound ping for hosted.
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "OLLAMA";
    const fetchFn = vi.fn(async () => ({ ok: true, status: 200 }) as Response);
    const r = await probeInference({ fetchFn });
    expect(r.mode).toBe("hosted");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("cor-3: passes an AbortSignal so a hung-but-connected endpoint is aborted", async () => {
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
    let receivedSignal: AbortSignal | undefined;
    // Simulate a connected-but-hung endpoint: resolve only when the signal aborts.
    const fetchFn = vi.fn((_url: string, init?: RequestInit) => {
      receivedSignal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      });
    });
    const r = await probeInference({ fetchFn: fetchFn as unknown as typeof fetch, timeoutMs: 50 });
    expect(receivedSignal).toBeInstanceOf(AbortSignal);
    expect(r.reachable).toBe(false);
    // The abort surfaces as a named cause (the socket is not leaked on a hang).
    expect(r.detail?.toLowerCase()).toMatch(/abort|unreachable/);
  });

  it("test-2: fail-closed bad COBRAIN_DEPLOYMENT_MODE makes the probe THROW (runCheck -> named down)", async () => {
    // resolveInferenceMode validates the deployment mode in the hosted branch, so a
    // typo throws. The aggregator's runCheck catches it and flips inference to down
    // with the named cause (asserted at the aggregator level below).
    delete process.env["COBRAIN_INFERENCE_PROVIDER"]; // hosted branch
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "bogus";
    const fetchFn = vi.fn(async () => ({ ok: true, status: 200 }) as Response);
    await expect(probeInference({ fetchFn })).rejects.toThrow(/COBRAIN_DEPLOYMENT_MODE/);
    expect(fetchFn).not.toHaveBeenCalled();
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

describe("probeInference mode is unified with dispatch (cor-2 / cor-6 / test-5)", () => {
  // The probe's reported mode MUST equal the canonical resolveInferenceMode dispatch
  // routes on, for ollama / byo / hosted AND for non-canonical casing (which is NOT
  // treated as local, matching the strict dispatcher). Proves no duplicated/diverged
  // mode logic remains in the probe.
  const cases: Array<{ provider: string | undefined; deployment?: string }> = [
    { provider: "ollama" },
    { provider: "byo", deployment: "selfhost" },
    { provider: undefined },
    { provider: "OLLAMA" }, // non-canonical casing -> hosted
    { provider: " ollama " }, // whitespace -> hosted
    { provider: "BYO" }, // non-canonical -> hosted
  ];
  for (const c of cases) {
    it(`provider=${JSON.stringify(c.provider)} deployment=${c.deployment ?? "(unset)"}: probe mode == resolveInferenceMode`, async () => {
      if (c.provider === undefined) delete process.env["COBRAIN_INFERENCE_PROVIDER"];
      else process.env["COBRAIN_INFERENCE_PROVIDER"] = c.provider;
      if (c.deployment) process.env["COBRAIN_DEPLOYMENT_MODE"] = c.deployment;
      else delete process.env["COBRAIN_DEPLOYMENT_MODE"];
      // byo needs a base or it short-circuits before the mode is meaningful; give it one.
      process.env["BYO_INFERENCE_BASE_URL"] = "https://litellm.internal/v1";

      const expected = resolveInferenceMode();
      const fetchFn = vi.fn(async () => ({ ok: true, status: 200 }) as Response);
      const r = await probeInference({ fetchFn });
      expect(r.mode).toBe(expected);
    });
  }
});

describe("probeMigrations (cor-1)", () => {
  const applied = (name: string) => ({
    migration_name: name,
    started_at: new Date(),
    finished_at: new Date(),
    rolled_back_at: null,
  });

  it("reports zero failed / zero not-applied when every shipped migration is applied ok", async () => {
    const queryRaw = vi.fn(async () => [applied("m1"), applied("m2")]);
    const r = await probeMigrations({ queryRaw, shippedMigrations: () => ["m1", "m2"] });
    expect(r.failed).toBe(0);
    expect(r.notApplied).toEqual([]);
  });

  it("cor-1: a started-but-never-finished row is a FAILED mid-apply (down), named", async () => {
    const queryRaw = vi.fn(async () => [
      applied("m1"),
      { migration_name: "m2", started_at: new Date(), finished_at: null, rolled_back_at: null },
    ]);
    const r = await probeMigrations({ queryRaw, shippedMigrations: () => ["m1", "m2"] });
    expect(r.failed).toBe(1);
    expect(r.failedNames).toContain("m2");
    // A failed row must NOT also be counted as not-applied.
    expect(r.notApplied).not.toContain("m2");
  });

  it("cor-1: a rolled-back row is failed (down), named", async () => {
    const queryRaw = vi.fn(async () => [
      { migration_name: "m1", started_at: new Date(), finished_at: new Date(), rolled_back_at: new Date() },
    ]);
    const r = await probeMigrations({ queryRaw, shippedMigrations: () => ["m1"] });
    expect(r.failed).toBe(1);
    expect(r.failedNames).toContain("m1");
  });

  it("cor-1: a shipped-but-not-applied migration is detected (the common drift), named", async () => {
    // m1 applied, m2 shipped in the image but has NO _prisma_migrations row.
    const queryRaw = vi.fn(async () => [applied("m1")]);
    const r = await probeMigrations({ queryRaw, shippedMigrations: () => ["m1", "m2"] });
    expect(r.failed).toBe(0);
    expect(r.notApplied).toEqual(["m2"]);
  });

  it("propagates a missing migrations table (never-migrated) as a throw", async () => {
    const queryRaw = vi.fn(async () => {
      throw new Error('relation "_prisma_migrations" does not exist');
    });
    await expect(
      probeMigrations({ queryRaw, shippedMigrations: () => [] }),
    ).rejects.toThrow(/_prisma_migrations/);
  });
});
