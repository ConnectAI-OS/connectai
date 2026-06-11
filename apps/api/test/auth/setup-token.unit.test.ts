// Unit: the one-time self-host setup token (S2 TASK-16). The token gates the first-admin bootstrap
// surface. Properties pinned here (SEC-gated, ADR-5 hardening contract):
//   - high entropy: generated token decodes to >= 32 bytes.
//   - vault-backed single-flight (session-key pattern): generated once on first boot when no token
//     is stored, persisted via writeSecret, converged across concurrent callers.
//   - emitted to stdout EXACTLY ONCE ("Self-host setup token: ..."), never logged again.
//   - SETUP_TOKEN env override: used verbatim, NOT written to the vault, NOT logged.
//   - constant-time verify: verifySetupToken matches the live token, rejects others, never throws.
//   - consumeSetupToken deletes the vault key (single-use).
// Hermetic: @connectai/vault is mocked (no Infisical, no file store). No em dashes (CLAUDE.md).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

const SETUP_TOKEN_KEY = "selfhost_setup_token";

const { getSetupToken, verifySetupToken, consumeSetupToken, __resetSetupTokenForTest } =
  await import("../../src/auth/setup-token.js");

let logSpy: ReturnType<typeof vi.spyOn>;
const prevEnv = process.env["SETUP_TOKEN"];

beforeEach(() => {
  vaultStore.clear();
  writeSecret.mockClear();
  readSecret.mockClear();
  deleteSecret.mockClear();
  delete process.env["SETUP_TOKEN"];
  __resetSetupTokenForTest();
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  if (prevEnv === undefined) delete process.env["SETUP_TOKEN"];
  else process.env["SETUP_TOKEN"] = prevEnv;
});

describe("getSetupToken (generated)", () => {
  it("generates a high-entropy token (>= 32 bytes), persists it, and emits it ONCE to stdout", async () => {
    const token = await getSetupToken();
    // base64url-decoded entropy must be at least 32 bytes.
    expect(Buffer.from(token, "base64url").length).toBeGreaterThanOrEqual(32);
    expect(writeSecret).toHaveBeenCalledTimes(1);
    expect(writeSecret.mock.calls[0]![0]).toBe(SETUP_TOKEN_KEY);

    // Emitted exactly once, containing the token.
    const emissions = logSpy.mock.calls.filter((c) =>
      String(c[0] ?? "").includes("Self-host setup token"),
    );
    expect(emissions).toHaveLength(1);
    expect(String(emissions[0]![0])).toContain(token);
  });

  it("caches: a second call returns the same token and does NOT emit again", async () => {
    const first = await getSetupToken();
    logSpy.mockClear();
    const second = await getSetupToken();
    expect(second).toBe(first);
    const emissions = logSpy.mock.calls.filter((c) =>
      String(c[0] ?? "").includes("Self-host setup token"),
    );
    expect(emissions).toHaveLength(0);
  });

  it("reads the stored token on a fresh process (cache reset) and does NOT regenerate or re-emit", async () => {
    const first = await getSetupToken();
    __resetSetupTokenForTest();
    writeSecret.mockClear();
    logSpy.mockClear();
    const second = await getSetupToken();
    expect(second).toBe(first);
    expect(writeSecret).not.toHaveBeenCalled();
    // A token READ from the vault is not re-emitted (it was already shown on the boot that wrote it).
    const emissions = logSpy.mock.calls.filter((c) =>
      String(c[0] ?? "").includes("Self-host setup token"),
    );
    expect(emissions).toHaveLength(0);
  });

  it("two concurrent first callers resolve to the SAME token, writing the vault at most once", async () => {
    const [a, b] = await Promise.all([getSetupToken(), getSetupToken()]);
    expect(a).toBe(b);
    expect(writeSecret.mock.calls.length).toBeLessThanOrEqual(1);
  });
});

describe("getSetupToken (SETUP_TOKEN env override)", () => {
  it("uses the env token verbatim, does NOT write the vault, and does NOT log it", async () => {
    process.env["SETUP_TOKEN"] = "operator-provided-override-token";
    __resetSetupTokenForTest();
    const token = await getSetupToken();
    expect(token).toBe("operator-provided-override-token");
    expect(writeSecret).not.toHaveBeenCalled();
    const emissions = logSpy.mock.calls.filter((c) =>
      String(c[0] ?? "").includes("Self-host setup token"),
    );
    expect(emissions).toHaveLength(0);
  });

  it("cor-2: consumeSetupToken in the env-override case SKIPS the vault delete entirely (no Infisical not-found)", async () => {
    // The env-override token was never vaulted, so consume must NOT call deleteSecret (a real
    // Infisical deleteSecret on the never-written key would throw a not-found, which previously
    // 500'd a successful setup). The cache is still cleared.
    process.env["SETUP_TOKEN"] = "operator-provided-override-token";
    __resetSetupTokenForTest();
    await getSetupToken();
    await consumeSetupToken();
    expect(deleteSecret).not.toHaveBeenCalled();
  });
});

describe("verifySetupToken", () => {
  it("accepts the live token and rejects a wrong one (and a length-mismatch), never throwing", async () => {
    const token = await getSetupToken();
    await expect(verifySetupToken(token)).resolves.toBe(true);
    await expect(verifySetupToken("wrong")).resolves.toBe(false);
    await expect(verifySetupToken(token + "x")).resolves.toBe(false);
    await expect(verifySetupToken("")).resolves.toBe(false);
  });
});

describe("consumeSetupToken", () => {
  it("deletes the vault token (single-use)", async () => {
    await getSetupToken();
    expect(vaultStore.has(SETUP_TOKEN_KEY)).toBe(true);
    await consumeSetupToken();
    expect(deleteSecret).toHaveBeenCalledWith(SETUP_TOKEN_KEY);
    expect(vaultStore.has(SETUP_TOKEN_KEY)).toBe(false);
  });

  it("cor-1/sec-3: swallows a deleteSecret failure (not-found / transient), never throwing", async () => {
    // A real Infisical deleteSecret can throw (e.g. the key is already gone). consume must treat that
    // as a safe no-op so a post-commit cleanup failure cannot 500 a committed, successful setup.
    await getSetupToken();
    deleteSecret.mockRejectedValueOnce(new Error("Secret not found: selfhost_setup_token"));
    await expect(consumeSetupToken()).resolves.toBeUndefined();
  });
});
