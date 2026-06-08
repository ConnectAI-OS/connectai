// Unit: the dev AES-256-GCM local-file fallback (no Infisical, no DB). Replaces the dropped predecessor
// encrypt.test.ts coverage so the local-store crypto path stays tested. Drives writeSecret /
// readSecret / deleteSecret with Infisical env unset and ENCRYPTION_SECRET set, so the local
// AES-256-GCM file store (LOCAL_SECRET_STORE_PATH) is the backend. Asserts round-trip, IV
// randomness across writes, mode-0600 on the store file, and GCM tamper rejection.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Isolate this suite's local store to a throwaway temp file and force the AES dev fallback.
// LOCAL_STORE_PATH is captured at infisical-client module-load time, so the env MUST be set
// BEFORE the dynamic import in beforeAll (a static import would bind the default /tmp path).
const STORE_PATH = join(mkdtempSync(join(tmpdir(), 'connectai-vault-test-')), 'local-secrets.json')

const ORIGINAL_ENV = { ...process.env }

let writeSecret: typeof import('../infisical-client')['writeSecret']
let readSecret: typeof import('../infisical-client')['readSecret']
let deleteSecret: typeof import('../infisical-client')['deleteSecret']

beforeAll(async () => {
  process.env.LOCAL_SECRET_STORE_PATH = STORE_PATH
  // 64 hex chars (32 bytes) -> valid AES-256 key.
  process.env.ENCRYPTION_SECRET = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff'
  delete process.env.INFISICAL_CLIENT_ID
  delete process.env.INFISICAL_CLIENT_SECRET
  delete process.env.INFISICAL_PROJECT_ID
  delete process.env.NODE_ENV
  const mod = await import('../infisical-client')
  writeSecret = mod.writeSecret
  readSecret = mod.readSecret
  deleteSecret = mod.deleteSecret
})

beforeEach(() => {
  // Start each test from an empty store.
  writeFileSync(STORE_PATH, '{}', { encoding: 'utf8', mode: 0o600 })
})

afterAll(() => {
  process.env = { ...ORIGINAL_ENV }
})

describe('infisical-client AES-256-GCM dev fallback', () => {
  it('round-trips a secret through the local store', async () => {
    const value = JSON.stringify({ token: 'oauth-token-abc123', refreshToken: 'refresh-xyz' })
    await writeSecret('cred_unit_1', value)
    expect(await readSecret('cred_unit_1')).toBe(value)
  })

  it('persists ciphertext, not plaintext, on disk', async () => {
    await writeSecret('cred_unit_2', 'super-secret-value')
    const onDisk = readFileSync(STORE_PATH, 'utf8')
    expect(onDisk).not.toContain('super-secret-value')
    // The stored blob is base64(IV|tag|ciphertext); decode the entry and check the framing.
    const store = JSON.parse(onDisk) as Record<string, string>
    const blob = Buffer.from(store['cred_unit_2'], 'base64')
    // 12-byte IV + 16-byte GCM tag + at least 1 byte ciphertext.
    expect(blob.length).toBeGreaterThan(12 + 16)
  })

  it('uses a fresh random IV per write (ciphertext differs for the same plaintext)', async () => {
    await writeSecret('cred_iv_a', 'same-secret')
    const a = JSON.parse(readFileSync(STORE_PATH, 'utf8'))['cred_iv_a']
    await writeSecret('cred_iv_b', 'same-secret')
    const b = JSON.parse(readFileSync(STORE_PATH, 'utf8'))['cred_iv_b']
    expect(a).not.toBe(b)
  })

  it('writes the local store file with mode 0600', async () => {
    await writeSecret('cred_mode', 'x')
    const mode = statSync(STORE_PATH).mode & 0o777
    expect(mode).toBe(0o600)
  })

  it('rejects a tampered blob on read (GCM auth-tag failure)', async () => {
    await writeSecret('cred_tamper', 'sensitive')
    const store = JSON.parse(readFileSync(STORE_PATH, 'utf8')) as Record<string, string>
    // Flip the last 4 base64 chars to corrupt the ciphertext/tag.
    store['cred_tamper'] = store['cred_tamper'].slice(0, -4) + 'AAAA'
    writeFileSync(STORE_PATH, JSON.stringify(store), { encoding: 'utf8', mode: 0o600 })
    await expect(readSecret('cred_tamper')).rejects.toThrow()
  })

  it('throws when reading a missing secret', async () => {
    await expect(readSecret('cred_absent')).rejects.toThrow(/not found/i)
  })

  it('deletes a secret from the local store', async () => {
    await writeSecret('cred_del', 'bye')
    await deleteSecret('cred_del')
    await expect(readSecret('cred_del')).rejects.toThrow(/not found/i)
  })
})
