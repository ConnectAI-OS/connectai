// Unit: getSessionSigningKey sources the instance HS256 signing key from the vault. On first use
// (no stored secret) it generates a 32-byte key, persists it base64 via writeSecret, and caches
// it. A later call returns the cached key without touching the vault again. A fresh process (cache
// reset) reads the stored value instead of regenerating. The key is never logged. Hermetic:
// @connectai/vault is mocked (no Infisical, no local file store). No em dashes (CLAUDE.md).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mutable in-memory vault fake. readSecret THROWS on an absent key (matches the real
// infisical-client.readSecret, which throws "Secret not found: <key>" rather than returning null).
const vaultStore = new Map<string, string>();
const writeSecret = vi.fn(async (key: string, value: string) => {
  vaultStore.set(key, value);
});
const readSecret = vi.fn(async (key: string) => {
  const v = vaultStore.get(key);
  if (v === undefined) throw new Error(`Secret not found: ${key}`);
  return v;
});

vi.mock("@connectai/vault", () => ({ readSecret, writeSecret }));

const KEY_NAME = "selfhost_session_signing_key";

const { getSessionSigningKey, __resetSessionKeyCacheForTest } = await import(
  "../../src/auth/session-key.js"
);

beforeEach(() => {
  vaultStore.clear();
  writeSecret.mockClear();
  readSecret.mockClear();
  __resetSessionKeyCacheForTest();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("getSessionSigningKey", () => {
  it("generates a 32-byte key and persists it base64 on first use", async () => {
    const key = await getSessionSigningKey();
    expect(key).toBeInstanceOf(Uint8Array);
    expect(key.length).toBe(32);
    expect(writeSecret).toHaveBeenCalledTimes(1);
    const [name, value] = writeSecret.mock.calls[0]!;
    expect(name).toBe(KEY_NAME);
    // Persisted as base64 of the 32 raw bytes.
    expect(Buffer.from(value, "base64")).toEqual(Buffer.from(key));
  });

  it("caches: a second call returns the same key without re-reading or re-writing the vault", async () => {
    const first = await getSessionSigningKey();
    readSecret.mockClear();
    writeSecret.mockClear();
    const second = await getSessionSigningKey();
    expect(Buffer.from(second)).toEqual(Buffer.from(first));
    expect(readSecret).not.toHaveBeenCalled();
    expect(writeSecret).not.toHaveBeenCalled();
  });

  it("reads the stored key on a fresh process (cache reset) and does NOT regenerate", async () => {
    const first = await getSessionSigningKey();
    expect(writeSecret).toHaveBeenCalledTimes(1);

    // Simulate a fresh process: clear the module cache but keep the vault contents.
    __resetSessionKeyCacheForTest();
    writeSecret.mockClear();

    const second = await getSessionSigningKey();
    expect(Buffer.from(second)).toEqual(Buffer.from(first));
    // It read the persisted value; it did not write (generate) a new one.
    expect(readSecret).toHaveBeenCalled();
    expect(writeSecret).not.toHaveBeenCalled();
  });

  it("returns a Uint8Array decoded from the stored base64", async () => {
    const raw = Buffer.alloc(32, 7);
    vaultStore.set(KEY_NAME, raw.toString("base64"));
    const key = await getSessionSigningKey();
    expect(Buffer.from(key)).toEqual(raw);
    expect(writeSecret).not.toHaveBeenCalled();
  });
});
