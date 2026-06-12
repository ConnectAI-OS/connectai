// S3 / TASK-23 BYO provider config hardening (sec-3, cor-1, cor-3). Exercises
// the REAL defaultRawByoFactory through the chokepoints (dispatchLLMCall for
// text, embed for embeddings) with COBRAIN_INFERENCE_PROVIDER=byo selected, so
// the actual BYO construction guards run (not a test-stubbed factory):
//
//   sec-3a: an empty BYO_INFERENCE_API_KEY fails closed naming that var.
//   sec-3b: a non-https (and non-loopback) BYO_INFERENCE_BASE_URL is rejected;
//           a localhost http URL is tolerated (it reaches construction).
//   cor-1 : a misconfigured BYO dispatch/embed returns the DEDICATED
//           ERROR_BYO_MISCONFIGURED code (not the generic 502 inference error).
//   cor-3 : BYO with BYO_INFERENCE_BASE_URL unset returns a fail-closed error
//           naming BYO_INFERENCE_BASE_URL, and the Vercel gateway factory is
//           NEVER touched.
//
// Hermetic: @connectai/database is mocked so the budget gate reads a no-limit
// row; no Postgres, no network.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  ERROR_BYO_MISCONFIGURED,
} from "../dispatch-llm.js";
import { embed } from "../embed.js";
import {
  __setRawByoFactoryForTests,
  BYO_INFERENCE_BASE_URL_ENV,
  BYO_INFERENCE_API_KEY_ENV,
} from "../byo.js";
import { __setRawGatewayFactoryForTests } from "../gateway.js";

function noLimitWorkspace() {
  findFirstMock.mockResolvedValue({ tokenBudget: null, dailySynthesisBudget: null });
}

/** A spy raw-gateway factory: it must NEVER be called on a BYO path. */
function spyGatewayFactory() {
  const calls = { count: 0 };
  const factory = () => {
    calls.count++;
    return (() => {
      throw new Error("GATEWAY REACHED — BYO path leaked to the billed gateway!");
    }) as unknown as ReturnType<typeof import("@ai-sdk/gateway").createGatewayProvider>;
  };
  return { calls, factory };
}

beforeEach(() => {
  findFirstMock.mockReset();
  process.env["NODE_ENV"] = "test";
  process.env["COBRAIN_DEPLOYMENT_MODE"] = "selfhost";
  process.env["COBRAIN_INFERENCE_PROVIDER"] = "byo";
  delete process.env["BYO_INFERENCE_BASE_URL"];
  delete process.env["BYO_INFERENCE_API_KEY"];
  // Use the REAL default BYO factory (do not stub it) so the construction guards run.
  __setRawByoFactoryForTests(null);
  __setRawGatewayFactoryForTests(null);
});

afterEach(() => {
  delete process.env["COBRAIN_DEPLOYMENT_MODE"];
  delete process.env["COBRAIN_INFERENCE_PROVIDER"];
  delete process.env["BYO_INFERENCE_BASE_URL"];
  delete process.env["BYO_INFERENCE_API_KEY"];
  __setRawByoFactoryForTests(null);
  __setRawGatewayFactoryForTests(null);
});

describe("BYO config: missing base URL (cor-3 + cor-1)", () => {
  it("TEXT: dispatch returns ERROR_BYO_MISCONFIGURED naming BYO_INFERENCE_BASE_URL; gateway never touched", async () => {
    noLimitWorkspace();
    // BYO_INFERENCE_BASE_URL unset, key present.
    process.env["BYO_INFERENCE_API_KEY"] = "operator-key";
    const gw = spyGatewayFactory();
    __setRawGatewayFactoryForTests(gw.factory);

    const result = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "x" }],
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe(ERROR_BYO_MISCONFIGURED);
      expect(result.error.message).toContain(BYO_INFERENCE_BASE_URL_ENV);
    }
    // The billed Vercel gateway factory was never constructed.
    expect(gw.calls.count).toBe(0);
  });

  it("EMBEDDINGS: embed returns ERROR_BYO_MISCONFIGURED naming BYO_INFERENCE_BASE_URL; gateway never touched", async () => {
    noLimitWorkspace();
    process.env["BYO_INFERENCE_API_KEY"] = "operator-key";
    const gw = spyGatewayFactory();
    __setRawGatewayFactoryForTests(gw.factory);

    const result = await embed({ workspaceId: "ws_1", texts: ["a derived passage"] });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe(ERROR_BYO_MISCONFIGURED);
      expect(result.error.message).toContain(BYO_INFERENCE_BASE_URL_ENV);
    }
    expect(gw.calls.count).toBe(0);
  });
});

describe("BYO config: empty API key (sec-3a)", () => {
  it("TEXT: a present base URL but empty key fails closed naming BYO_INFERENCE_API_KEY", async () => {
    noLimitWorkspace();
    process.env["BYO_INFERENCE_BASE_URL"] = "https://litellm.operator.internal/v1";
    process.env["BYO_INFERENCE_API_KEY"] = "   "; // whitespace -> treated as empty

    const result = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "x" }],
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe(ERROR_BYO_MISCONFIGURED);
      expect(result.error.message).toContain(BYO_INFERENCE_API_KEY_ENV);
    }
  });

  it("EMBEDDINGS: a present base URL but missing key fails closed naming BYO_INFERENCE_API_KEY", async () => {
    noLimitWorkspace();
    process.env["BYO_INFERENCE_BASE_URL"] = "https://vllm.operator.internal/v1";
    // key unset entirely.

    const result = await embed({ workspaceId: "ws_1", texts: ["a derived passage"] });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe(ERROR_BYO_MISCONFIGURED);
      expect(result.error.message).toContain(BYO_INFERENCE_API_KEY_ENV);
    }
  });
});

describe("BYO config: https enforcement (sec-3b)", () => {
  it("rejects a non-https, non-loopback base URL with a clear cleartext error", async () => {
    noLimitWorkspace();
    process.env["BYO_INFERENCE_BASE_URL"] = "http://litellm.operator.internal/v1";
    process.env["BYO_INFERENCE_API_KEY"] = "operator-key";

    const result = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "x" }],
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe(ERROR_BYO_MISCONFIGURED);
      expect(result.error.message).toMatch(/https/);
      expect(result.error.message).toContain(BYO_INFERENCE_BASE_URL_ENV);
    }
  });

  it("ALLOWS http for a localhost endpoint (traffic never leaves the box) -> reaches construction", async () => {
    noLimitWorkspace();
    process.env["BYO_INFERENCE_BASE_URL"] = "http://localhost:11434/v1";
    process.env["BYO_INFERENCE_API_KEY"] = "operator-key";

    // localhost http passes the guard, so construction proceeds to the real
    // @ai-sdk/openai-compatible provider; the call then fails at the network
    // (no server), NOT with a BYO-misconfigured config error.
    const result = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "x" }],
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      // The construction guard did NOT reject it (not a config error).
      expect(result.error.code).not.toBe(ERROR_BYO_MISCONFIGURED);
    }
  });
});
