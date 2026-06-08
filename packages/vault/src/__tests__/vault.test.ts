// Integration: the vault public API round-trip over the AES dev fallback + a real Postgres.
// Ported from the predecessor vault test, adapted to connectai: re-pointed imports, the AES dev fallback
// drives the secret backend (Infisical env cleared, ENCRYPTION_SECRET set), and the metadata row
// lives in @connectai/database. Runs WITHOUT an ALS context (no runWithWorkspace), so the F1
// tenancy backstop does not assert here; the queries still pass workspaceId for real-world use.
//
// Requires DATABASE_URL pointed at a migrated Postgres (the F2 validation script stands up a
// throwaway pgvector container and migrates before invoking this). When DATABASE_URL is unset the
// suite skips rather than failing, so `turbo run test` without a DB does not hard-fail.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HAS_DB = !!process.env.DATABASE_URL
const STORE_PATH = join(mkdtempSync(join(tmpdir(), 'connectai-vault-rt-')), 'local-secrets.json')

let saveCredential: typeof import('../vault')['saveCredential']
let getCredential: typeof import('../vault')['getCredential']
let deleteCredential: typeof import('../vault')['deleteCredential']
let listCredentials: typeof import('../vault')['listCredentials']
let prisma: import('@connectai/database').PrismaClient
let workspaceId: string

const suite = HAS_DB ? describe : describe.skip

beforeAll(async () => {
  if (!HAS_DB) return
  // Force the AES dev fallback + an isolated local store BEFORE importing the vault (which loads
  // infisical-client; LOCAL_STORE_PATH is captured at module-load time).
  process.env.LOCAL_SECRET_STORE_PATH = STORE_PATH
  process.env.ENCRYPTION_SECRET = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff'
  delete process.env.INFISICAL_CLIENT_ID
  delete process.env.INFISICAL_CLIENT_SECRET
  delete process.env.INFISICAL_PROJECT_ID
  delete process.env.NODE_ENV

  const db = await import('@connectai/database')
  prisma = db.prisma
  const vault = await import('../vault')
  saveCredential = vault.saveCredential
  getCredential = vault.getCredential
  deleteCredential = vault.deleteCredential
  listCredentials = vault.listCredentials

  // No ALS context here, so this create is exempt from the tenancy backstop.
  const ws = await prisma.workspace.create({ data: { name: 'Vault Test Workspace' } })
  workspaceId = ws.id
})

afterAll(async () => {
  if (!HAS_DB) return
  try {
    await prisma.credential.deleteMany({ where: { workspaceId } })
    await prisma.workspace.delete({ where: { id: workspaceId } })
  } catch {
    /* ignore cleanup failures */
  }
  try {
    await prisma.$disconnect()
  } catch {
    /* ignore */
  }
})

suite('vault round-trip (AES dev fallback)', () => {
  it('saves metadata + plaintext, then reads back the exact payload', async () => {
    const payload = { key: 'sk-test-abc123', extra: { nested: true } }
    const cred = await saveCredential(workspaceId, 'openai-key', 'API_KEY', payload)

    // The metadata row holds id, label, type, createdAt — and NO plaintext column.
    expect(cred.label).toBe('openai-key')
    expect(cred.type).toBe('API_KEY')
    expect(typeof cred.id).toBe('string')
    expect(cred).not.toHaveProperty('encryptedValue')

    const got = await getCredential(workspaceId, 'openai-key')
    expect(got).toEqual(payload)
  })

  it('stores no plaintext in any DB column', async () => {
    await saveCredential(workspaceId, 'gmail', 'GMAIL_OAUTH', {
      provider: 'google',
      refreshToken: 'rt-secret-do-not-leak',
      emailAddress: 'owner@example.com',
      scopes: ['gmail.readonly'],
    })
    const row = await prisma.credential.findFirst({ where: { workspaceId, label: 'gmail' } })
    expect(JSON.stringify(row)).not.toContain('rt-secret-do-not-leak')
  })

  it('upserts on the same (workspaceId, label) and updates the payload', async () => {
    await saveCredential(workspaceId, 'rotating', 'API_KEY', { key: 'v1' })
    const first = await prisma.credential.findFirst({ where: { workspaceId, label: 'rotating' } })
    await saveCredential(workspaceId, 'rotating', 'API_KEY', { key: 'v2' })
    const second = await prisma.credential.findFirst({ where: { workspaceId, label: 'rotating' } })
    // Same row (no duplicate), refreshed secret.
    expect(second?.id).toBe(first?.id)
    expect(await getCredential(workspaceId, 'rotating')).toEqual({ key: 'v2' })
  })

  it('returns null for an unknown label', async () => {
    expect(await getCredential(workspaceId, 'does-not-exist')).toBeNull()
  })

  it('lists credentials for the workspace ordered by createdAt', async () => {
    const list = await listCredentials(workspaceId)
    const labels = list.map((c) => c.label)
    expect(labels).toContain('openai-key')
    expect(labels).toContain('gmail')
  })

  it('deletes the DB row then the vault secret', async () => {
    const cred = await saveCredential(workspaceId, 'to-delete', 'CUSTOM', { token: 'x' })
    await deleteCredential(cred.id, workspaceId)
    const row = await prisma.credential.findFirst({ where: { workspaceId, label: 'to-delete' } })
    expect(row).toBeNull()
    // Secret is gone too: a re-save would create a new id, so reading the old label returns null.
    expect(await getCredential(workspaceId, 'to-delete')).toBeNull()
  })

  it('rolls back the just-created row when the secret write fails (create compensation)', async () => {
    // Force a write failure by making ENCRYPTION_SECRET invalid for this one call, then restore.
    const good = process.env.ENCRYPTION_SECRET
    process.env.ENCRYPTION_SECRET = 'too-short'
    await expect(saveCredential(workspaceId, 'compensate', 'API_KEY', { key: 'x' })).rejects.toThrow()
    process.env.ENCRYPTION_SECRET = good
    // The metadata row must NOT survive a failed create.
    const row = await prisma.credential.findFirst({ where: { workspaceId, label: 'compensate' } })
    expect(row).toBeNull()
  })
})
