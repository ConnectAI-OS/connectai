// Chokepoint tests. Hermetic: @connectai/database is mocked so the budget
// gate reads a fake Workspace row (no real Postgres needed), and the
// model runner is stubbed so no network is touched.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// --- Mock @connectai/database so checkWorkspaceBudget reads a fake row. ---
const findFirstMock = vi.fn();
vi.mock("@connectai/database", () => ({
  prisma: {
    workspace: {
      findFirst: (...args: unknown[]) => findFirstMock(...args),
    },
  },
}));

import {
  dispatchLLMCall,
  __setRunnerForTests,
  __resetMockSeedCacheForTests,
  COBRAIN_LLM_MOCK_SEED_INVALID_FIXTURE,
  ERROR_LLM_PROVIDER_OVERLOAD,
} from "../dispatch-llm.js";
import { BUDGET_ERROR_CODE } from "../budget.js";
import {
  isOverloadError,
  openOverloadCircuit,
  isOverloadCircuitOpen,
  __resetOverloadCircuitForTests,
} from "../circuit.js";

// A workspace with no configured budgets (both null = no limit).
function noLimitWorkspace() {
  findFirstMock.mockResolvedValue({ tokenBudget: null, dailySynthesisBudget: null });
}

beforeEach(() => {
  findFirstMock.mockReset();
  delete process.env.COBRAIN_LLM_MOCK_SEED;
  __setRunnerForTests(null);
  __resetMockSeedCacheForTests();
  __resetOverloadCircuitForTests();
});

afterEach(() => {
  __setRunnerForTests(null);
  delete process.env.COBRAIN_LLM_MOCK_SEED;
});

describe("COBRAIN_LLM_MOCK_SEED mock seam", () => {
  it("replays a canned transcript with no network call", async () => {
    noLimitWorkspace();
    process.env.COBRAIN_LLM_MOCK_SEED = "happy";

    const result = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "you are a brain",
      messages: [{ role: "user", content: "derive" }],
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.finalText).toBe(
        "Derived: the company brain summary for this workspace.",
      );
      expect(result.data.finishReason).toBe("end_turn");
      expect(result.data.contractOk).toBe(true);
      expect(result.data.contractRetries).toBe(0);
    }
  });

  it("surfaces a structured INVALID_FIXTURE error for a malformed fixture", async () => {
    noLimitWorkspace();
    process.env.COBRAIN_LLM_MOCK_SEED = "invalid";

    const result = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "x" }],
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain(
        COBRAIN_LLM_MOCK_SEED_INVALID_FIXTURE,
      );
    }
  });
});

describe("dev-seam env gating is fail-closed (default-deny)", () => {
  const originalNodeEnv = process.env["NODE_ENV"];
  const realFetch = globalThis.fetch;
  afterEach(() => {
    if (originalNodeEnv === undefined) delete process.env["NODE_ENV"];
    else process.env["NODE_ENV"] = originalNodeEnv;
    globalThis.fetch = realFetch;
  });

  it("test-only seams THROW when NODE_ENV is an unknown value (e.g. 'staging')", () => {
    process.env["NODE_ENV"] = "staging";
    expect(() => __setRunnerForTests(null)).toThrow(/must not be called in production/);
  });

  it("test-only seams THROW when NODE_ENV is unset", () => {
    delete process.env["NODE_ENV"];
    expect(() => __setRunnerForTests(null)).toThrow(/must not be called in production/);
  });

  it("the COBRAIN_LLM_MOCK_SEED seam is OFF for an unknown NODE_ENV (ignores the env var)", async () => {
    // NODE_ENV='staging' is treated as production: the mock seam must NOT
    // activate even though COBRAIN_LLM_MOCK_SEED is set. With no real network
    // reachable, the call surfaces an inference/unreachable error rather than
    // replaying the canned transcript.
    process.env["NODE_ENV"] = "staging";
    process.env["COBRAIN_LLM_MOCK_SEED"] = "happy";
    noLimitWorkspace();
    globalThis.fetch = (async () => {
      throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    }) as unknown as typeof fetch;
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";

    const result = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "x" }],
    });

    // Did NOT replay the "happy" transcript (that would be ok:true with the
    // canned finalText); instead it tried the real runner and failed.
    expect(result.ok).toBe(false);
    delete process.env["COBRAIN_INFERENCE_PROVIDER"];
  });
});

describe("budget gate", () => {
  it("denies an over-budget workspace (dailySynthesisBudget=0) and never calls the runner", async () => {
    findFirstMock.mockResolvedValue({ tokenBudget: null, dailySynthesisBudget: 0 });
    const runner = vi.fn();
    __setRunnerForTests(async () => {
      runner();
      return { finalText: "should not run", finishReason: "end_turn" };
    });

    const result = await dispatchLLMCall({
      workspaceId: "ws_broke",
      kind: "synthesis",
      system: "s",
      messages: [{ role: "user", content: "synthesize" }],
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe(BUDGET_ERROR_CODE);
      expect(result.error.statusHint).toBe(429);
    }
    expect(runner).not.toHaveBeenCalled();
  });

  it("denies when tokenBudget is exhausted (0)", async () => {
    findFirstMock.mockResolvedValue({ tokenBudget: 0, dailySynthesisBudget: null });
    const runner = vi.fn();
    __setRunnerForTests(async () => {
      runner();
      return { finalText: "x", finishReason: "end_turn" };
    });

    const result = await dispatchLLMCall({
      workspaceId: "ws_broke",
      kind: "query",
      system: "s",
      messages: [{ role: "user", content: "q" }],
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe(BUDGET_ERROR_CODE);
    expect(runner).not.toHaveBeenCalled();
  });

  it("denies when the estimate exceeds tokenBudget", async () => {
    findFirstMock.mockResolvedValue({ tokenBudget: 100, dailySynthesisBudget: null });
    const runner = vi.fn(async () => ({ finalText: "x", finishReason: "end_turn" }));
    __setRunnerForTests(runner);

    const result = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "q" }],
      estimatedTokens: 500,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe(BUDGET_ERROR_CODE);
    expect(runner).not.toHaveBeenCalled();
  });

  it("allows a null-budget workspace (no limit) through to the runner", async () => {
    noLimitWorkspace();
    __setRunnerForTests(async () => ({
      finalText: "ran",
      finishReason: "end_turn",
    }));

    const result = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "q" }],
    });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.finalText).toBe("ran");
  });

  it("denies when the workspace row is missing", async () => {
    findFirstMock.mockResolvedValue(null);
    const runner = vi.fn(async () => ({ finalText: "x", finishReason: "end_turn" }));
    __setRunnerForTests(runner);

    const result = await dispatchLLMCall({
      workspaceId: "ws_unknown",
      system: "s",
      messages: [{ role: "user", content: "q" }],
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe(BUDGET_ERROR_CODE);
    expect(runner).not.toHaveBeenCalled();
  });
});

describe("audit hooks", () => {
  it("calls onCall before the runner and onCallFinalized on success, with hashes only", async () => {
    noLimitWorkspace();
    const order: string[] = [];
    __setRunnerForTests(async () => {
      order.push("runner");
      return { finalText: "ok-text", finishReason: "end_turn" };
    });

    let phase1: unknown;
    let phase2: unknown;

    const result = await dispatchLLMCall({
      workspaceId: "ws_1",
      proposedActionId: "pa_1",
      system: "s",
      messages: [{ role: "user", content: "q" }],
      onCall: (ctx) => {
        order.push("onCall");
        phase1 = ctx;
      },
      onCallFinalized: (ctx) => {
        order.push("onCallFinalized");
        phase2 = ctx;
      },
    });

    expect(result.ok).toBe(true);
    expect(order).toEqual(["onCall", "runner", "onCallFinalized"]);
    // Phase 1 carries a hash, not the raw prompt.
    expect((phase1 as { inputHash: string }).inputHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(phase1)).not.toContain("q");
    // Phase 2 carries ok + an output hash, no raw completion.
    expect((phase2 as { ok: boolean }).ok).toBe(true);
    expect((phase2 as { outputHash: string }).outputHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(phase2)).not.toContain("ok-text");
  });

  it("finalizes with ok=false on a runner failure", async () => {
    noLimitWorkspace();
    __setRunnerForTests(async () => {
      throw new Error("boom");
    });

    let phase2: { ok: boolean; errorCode: string | null } | undefined;
    const result = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "q" }],
      onCallFinalized: (ctx) => {
        phase2 = { ok: ctx.ok, errorCode: ctx.errorCode };
      },
    });

    expect(result.ok).toBe(false);
    expect(phase2?.ok).toBe(false);
    expect(phase2?.errorCode).toBeTruthy();
  });
});

describe("output-contract retry", () => {
  it("retries on validateOutput=false up to the cap then fails", async () => {
    noLimitWorkspace();
    let calls = 0;
    __setRunnerForTests(async () => {
      calls++;
      return { finalText: "bad", finishReason: "end_turn" };
    });

    const result = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "q" }],
      validateOutput: () => false,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("OUTPUT_CONTRACT_VIOLATION");
    // 1 initial attempt + 2 retries = 3 runner calls.
    expect(calls).toBe(3);
  });

  it("re-checks the budget per attempt: a retry is blocked when budget is exhausted between attempts", async () => {
    // First budget read (attempt 0) sees no limit; the budget is then
    // exhausted (tokenBudget=0) before the retry, so the per-attempt gate
    // must block the second runner call.
    findFirstMock
      .mockResolvedValueOnce({ tokenBudget: null, dailySynthesisBudget: null })
      .mockResolvedValue({ tokenBudget: 0, dailySynthesisBudget: null });

    let calls = 0;
    __setRunnerForTests(async () => {
      calls++;
      return { finalText: "bad", finishReason: "end_turn" };
    });

    const result = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "q" }],
      validateOutput: () => false,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe(BUDGET_ERROR_CODE);
    // Only the first attempt ran; the retry was blocked by the re-check, so
    // the workspace did not spend 3x.
    expect(calls).toBe(1);
    // The budget gate was consulted once up front plus once for the retry.
    expect(findFirstMock).toHaveBeenCalledTimes(2);
  });

  it("succeeds and reports contractRetries when a later attempt validates", async () => {
    noLimitWorkspace();
    let calls = 0;
    __setRunnerForTests(async () => {
      calls++;
      return { finalText: calls >= 2 ? "good" : "bad", finishReason: "end_turn" };
    });

    const result = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "q" }],
      validateOutput: (t) => t === "good",
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.finalText).toBe("good");
      expect(result.data.contractRetries).toBe(1);
    }
  });
});

describe("overload circuit detector + mapping", () => {
  it("maps a direct 429 to LLM_PROVIDER_OVERLOAD and opens the circuit", async () => {
    noLimitWorkspace();
    __setRunnerForTests(async () => {
      throw Object.assign(new Error("overloaded"), { status: 429 });
    });

    const result = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "q" }],
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe(ERROR_LLM_PROVIDER_OVERLOAD);
    expect(isOverloadCircuitOpen()).toBe(true);
  });

  it("detects direct, RetryError-wrapped, and cause-wrapped overload statuses", () => {
    // Direct 402 / 429 / 529.
    expect(isOverloadError({ status: 402 })).toBe(true);
    expect(isOverloadError({ status: 429 })).toBe(true);
    expect(isOverloadError({ status: 529 })).toBe(true);
    // A non-overload status is not detected.
    expect(isOverloadError({ status: 400 })).toBe(false);
    // RetryError-style wrapper: marker on inner errors.
    expect(isOverloadError({ errors: [{ status: 500 }, { status: 529 }] })).toBe(true);
    // Single-level cause chain.
    expect(isOverloadError(new Error("wrap", { cause: { status: 429 } }))).toBe(true);
    // 403 with a credit/billing message.
    expect(isOverloadError({ status: 403, message: "insufficient credit balance" })).toBe(true);
    expect(isOverloadError({ status: 403, message: "forbidden" })).toBe(false);
  });

  it("refuses a second call while the circuit is open, WITHOUT invoking the runner", async () => {
    noLimitWorkspace();

    // First call: the runner throws a 429, which maps to overload and trips
    // the circuit.
    __setRunnerForTests(async () => {
      throw Object.assign(new Error("overloaded"), { status: 429 });
    });
    const first = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "q" }],
    });
    expect(first.ok).toBe(false);
    if (!first.ok) expect(first.error.code).toBe(ERROR_LLM_PROVIDER_OVERLOAD);
    expect(isOverloadCircuitOpen()).toBe(true);

    // Second call within the window: the circuit gate must fail fast BEFORE
    // the runner is reached.
    const runner = vi.fn(async () => ({ finalText: "x", finishReason: "end_turn" }));
    __setRunnerForTests(runner);
    const second = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "q" }],
    });

    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.error.code).toBe(ERROR_LLM_PROVIDER_OVERLOAD);
      expect(second.error.statusHint).toBe(429);
      expect(second.error.message).toContain("circuit open");
    }
    expect(runner).not.toHaveBeenCalled();
  });

  it("openOverloadCircuit returns true only on the first transition", () => {
    __resetOverloadCircuitForTests();
    const t0 = 1_000_000;
    // First open transitions closed -> open: true.
    expect(openOverloadCircuit(t0)).toBe(true);
    // A second open while still inside the window: false (already open).
    expect(openOverloadCircuit(t0 + 10)).toBe(false);
    expect(isOverloadCircuitOpen(t0 + 10)).toBe(true);
    // The window is measured from the most recent open (t0 + 10), so it
    // stays open up to t0 + 10 + 60_000 and is closed just after.
    expect(isOverloadCircuitOpen(t0 + 10 + 60_001)).toBe(false);
  });
});
