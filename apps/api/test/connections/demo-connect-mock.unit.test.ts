// CON-91 demo-connect mode: env-gating + the security guarantee that the validation/vault bypass is
// STRICTLY inert unless COBRAIN_DEMO_CONNECT_MOCK=1. These are fast unit tests: the DB writes the demo
// branch performs are driven by a hand-rolled fake prisma (no Postgres container or network), and the
// live-validation path is driven by an injected fetcher stub. The point is to prove the gate, not to
// re-prove the DB upsert shape (covered by the integration tests).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isDemoConnectMockEnabled } from "../../src/application/services/connections/demo-connect-mock.js";
import {
  connectProviderWithCredentials,
} from "../../src/application/services/connections/connect-with-token.js";

const ENV_KEY = "COBRAIN_DEMO_CONNECT_MOCK";
let savedEnv: string | undefined;

beforeEach(() => {
  savedEnv = process.env[ENV_KEY];
  delete process.env[ENV_KEY];
});
afterEach(() => {
  if (savedEnv === undefined) delete process.env[ENV_KEY];
  else process.env[ENV_KEY] = savedEnv;
});

// A fake prisma covering exactly the calls the demo provisioning path makes (ProviderConnection upsert,
// ProviderAccount findFirst/create, ConnectorType findUnique, Connection findFirst/create). Each method
// is a spy so the test can assert what was and was not written.
function fakeDemoPrisma() {
  return {
    providerConnection: {
      upsert: vi.fn(async () => ({ id: "pc_demo" })),
    },
    providerAccount: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async () => ({ id: "pa_demo" })),
      update: vi.fn(async () => ({ id: "pa_demo" })),
    },
    connectorType: {
      findUnique: vi.fn(async () => ({ id: "ct_demo" })),
    },
    connection: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async () => ({ id: "bc_demo" })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
  };
}

describe("isDemoConnectMockEnabled (env gating)", () => {
  it("is true ONLY for the exact string '1'", () => {
    process.env[ENV_KEY] = "1";
    expect(isDemoConnectMockEnabled()).toBe(true);
  });

  it("is false when unset", () => {
    delete process.env[ENV_KEY];
    expect(isDemoConnectMockEnabled()).toBe(false);
  });

  it.each(["0", "true", "yes", "", " 1 ", "01"])(
    "is false for a non-'1' value (%j)",
    (value) => {
      process.env[ENV_KEY] = value;
      expect(isDemoConnectMockEnabled()).toBe(false);
    },
  );
});

describe("connectProviderWithCredentials — demo-connect bypass", () => {
  it("with the flag SET: marks READY without calling the validate fetcher or vaulting", async () => {
    process.env[ENV_KEY] = "1";
    const fetcher = vi.fn() as unknown as typeof fetch;
    const saveCredentialFn = vi.fn();
    const prisma = fakeDemoPrisma();

    const result = await connectProviderWithCredentials(prisma as never, {
      workspaceId: "ws_demo",
      provider: "slack",
      credentials: { token: "anything-the-operator-pastes" },
      fetcher,
      saveCredentialFn: saveCredentialFn as never,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.status).toBe("READY");
      expect(result.data.providerConnectionId).toBe("pc_demo");
      expect(result.data.brainConnectionId).toBe("bc_demo");
    }
    // The bypass is the whole point: no live validation ping, no vault write.
    expect(fetcher).not.toHaveBeenCalled();
    expect(saveCredentialFn).not.toHaveBeenCalled();
    // The connector was actually marked READY in the (fake) DB.
    expect(prisma.providerConnection.upsert).toHaveBeenCalledTimes(1);
    const upsertArg = prisma.providerConnection.upsert.mock.calls[0]![0] as {
      create: { status: string; credentialId?: unknown };
    };
    expect(upsertArg.create.status).toBe("READY");
    // No credential is vaulted in demo mode, so the row carries no credentialId.
    expect(upsertArg.create.credentialId).toBeUndefined();
  });

  it("with the flag UNSET: the bypass is inert — live validation runs and an invalid token rejects", async () => {
    delete process.env[ENV_KEY];
    // prisma must not be touched on the invalid-credential path (validation rejects before any write).
    const explodingPrisma = new Proxy(
      {},
      {
        get() {
          throw new Error("prisma must not be touched when the flag is unset and the credential is invalid");
        },
      },
    ) as never;
    const fetcher = vi.fn(async () =>
      new Response(JSON.stringify({ ok: false, error: "invalid_auth" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    ) as unknown as typeof fetch;
    const saveCredentialFn = vi.fn();

    const result = await connectProviderWithCredentials(explodingPrisma, {
      workspaceId: "ws_demo",
      provider: "slack",
      credentials: { token: "bogus" },
      fetcher,
      saveCredentialFn: saveCredentialFn as never,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("SLACK_TOKEN_INVALID");
    // Live validation actually ran (fetcher called) and nothing was vaulted.
    expect(fetcher).toHaveBeenCalled();
    expect(saveCredentialFn).not.toHaveBeenCalled();
  });
});
