// Unit: the ADR-5 boot-time setup-token emission gate (emitSetupTokenAtBootIfUnconfigured). The
// one-time setup token must be emitted to stdout at BOOT on an unconfigured local self-host instance
// (so an operator can copy it from `docker logs`), NOT lazily on the first POST /bootstrap/setup. The
// gate must fire ONLY when: AUTH_MODE=local, no operator exists (user.count()==0), and no SETUP_TOKEN
// env override. Hermetic: @connectai/vault is mocked; prisma is a fake exposing only user.count.
// No DB, no listener (buildServer is never called). No em dashes (CLAUDE.md).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Deterministic in-memory vault so getSetupToken can generate-persist-emit without Infisical.
const vaultStore = new Map<string, string>();
const writeSecret = vi.fn(async (key: string, value: string) => {
  vaultStore.set(key, value);
});
const readSecret = vi.fn(async (key: string) => {
  const v = vaultStore.get(key);
  if (v === undefined) throw new Error(`Secret not found: ${key}`);
  return v;
});
const deleteSecret = vi.fn(async (key: string) => {
  vaultStore.delete(key);
});
vi.mock("@connectai/vault", () => ({ readSecret, writeSecret, deleteSecret }));

// A fake prisma exposing only the one method the boot helper calls. `userCount` is mutated per test.
let userCount = 0;
const fakePrisma = {
  user: { count: async () => userCount },
} as unknown as import("@connectai/database").PrismaClient;

const { emitSetupTokenAtBootIfUnconfigured } = await import("../../src/index.js");
const { __resetSetupTokenForTest } = await import("../../src/auth/setup-token.js");

const prevMode = process.env["AUTH_MODE"];
const prevSetup = process.env["SETUP_TOKEN"];
let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vaultStore.clear();
  writeSecret.mockClear();
  readSecret.mockClear();
  deleteSecret.mockClear();
  userCount = 0;
  delete process.env["SETUP_TOKEN"];
  __resetSetupTokenForTest();
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  if (prevMode === undefined) delete process.env["AUTH_MODE"];
  else process.env["AUTH_MODE"] = prevMode;
  if (prevSetup === undefined) delete process.env["SETUP_TOKEN"];
  else process.env["SETUP_TOKEN"] = prevSetup;
});

function emissions(): unknown[] {
  return logSpy.mock.calls.filter((c) => String(c[0] ?? "").includes("Self-host setup token"));
}

describe("emitSetupTokenAtBootIfUnconfigured (ADR-5 boot emission gate)", () => {
  it("emits the token at boot when local + unconfigured + no env override", async () => {
    process.env["AUTH_MODE"] = "local";
    userCount = 0;
    const did = await emitSetupTokenAtBootIfUnconfigured(fakePrisma);
    expect(did).toBe(true);
    // The token was resolved (generated + persisted) and emitted ONCE to stdout.
    expect(writeSecret).toHaveBeenCalledTimes(1);
    expect(emissions()).toHaveLength(1);
  });

  it("does NOT emit when an operator already exists (configured instance)", async () => {
    process.env["AUTH_MODE"] = "local";
    userCount = 1;
    const did = await emitSetupTokenAtBootIfUnconfigured(fakePrisma);
    expect(did).toBe(false);
    // No token was generated/persisted and nothing was printed (the surface is closed; re-printing a
    // defunct token would be noise + a leak).
    expect(writeSecret).not.toHaveBeenCalled();
    expect(emissions()).toHaveLength(0);
  });

  it("does NOT emit in AUTH_MODE=firebase", async () => {
    process.env["AUTH_MODE"] = "firebase";
    userCount = 0;
    const did = await emitSetupTokenAtBootIfUnconfigured(fakePrisma);
    expect(did).toBe(false);
    expect(writeSecret).not.toHaveBeenCalled();
    expect(emissions()).toHaveLength(0);
  });

  it("does NOT emit when SETUP_TOKEN env override is set (operator already holds it; never logged)", async () => {
    process.env["AUTH_MODE"] = "local";
    process.env["SETUP_TOKEN"] = "operator-provided-override";
    userCount = 0;
    const did = await emitSetupTokenAtBootIfUnconfigured(fakePrisma);
    expect(did).toBe(false);
    expect(emissions()).toHaveLength(0);
  });
});
