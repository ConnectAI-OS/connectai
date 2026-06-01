import { createCipheriv, createDecipheriv, randomBytes } from 'crypto'
import { readFileSync, writeFileSync, existsSync } from 'fs'

// ---------------------------------------------------------------------------
// Local AES-256-GCM fallback — used when INFISICAL_CLIENT_ID is not set.
// Secrets are stored as encrypted blobs in a shared JSON file so config
// and the render service can access the same secrets in dev. This is
// intentionally dev-only; production always uses Infisical.
// ---------------------------------------------------------------------------

const LOCAL_STORE_PATH = process.env.LOCAL_SECRET_STORE_PATH ?? '/tmp/cobrain-local-secrets.json'
const LOCAL_STORE_MAX_SIZE = 1000

function loadLocalStore(): Map<string, string> {
  try {
    if (existsSync(LOCAL_STORE_PATH)) {
      const data = JSON.parse(readFileSync(LOCAL_STORE_PATH, 'utf8'))
      return new Map(Object.entries(data))
    }
  } catch { /* corrupted file — start fresh */ }
  return new Map()
}

function persistLocalStore(store: Map<string, string>): void {
  writeFileSync(LOCAL_STORE_PATH, JSON.stringify(Object.fromEntries(store)), { encoding: 'utf8', mode: 0o600 })
}

function getLocalKey(): Buffer {
  const hex = process.env.ENCRYPTION_SECRET
  if (!hex) {
    throw new Error(
      'ENCRYPTION_SECRET is required when Infisical is not configured. ' +
      'Set it to a 64-hex-char key, or configure INFISICAL_CLIENT_ID/SECRET/PROJECT_ID.'
    )
  }
  const buf = Buffer.from(hex, 'hex')
  if (buf.length !== 32) throw new Error('ENCRYPTION_SECRET must be 32 bytes (64 hex chars)')
  return buf
}

function localEncrypt(plaintext: string): string {
  const key = getLocalKey()
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, enc]).toString('base64')
}

function localDecrypt(blob: string): string {
  const key = getLocalKey()
  const buf = Buffer.from(blob, 'base64')
  const iv = buf.subarray(0, 12)
  const tag = buf.subarray(12, 28)
  const enc = buf.subarray(28)
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  return decipher.update(enc) + decipher.final('utf8')
}

function isInfisicalConfigured(): boolean {
  return !!(process.env.INFISICAL_CLIENT_ID && process.env.INFISICAL_CLIENT_SECRET && process.env.INFISICAL_PROJECT_ID)
}

// ---------------------------------------------------------------------------
// Infisical client (only instantiated when credentials are present)
// ---------------------------------------------------------------------------

type InfisicalSdkClient = {
  createSecret(opts: {
    secretName: string
    secretValue: string
    environment: string
    projectId: string
  }): Promise<unknown>
  updateSecret(opts: {
    secretName: string
    secretValue: string
    environment: string
    projectId: string
  }): Promise<unknown>
  getSecret(opts: {
    secretName: string
    environment: string
    projectId: string
  }): Promise<{ secretValue: string }>
  deleteSecret(opts: {
    secretName: string
    environment: string
    projectId: string
  }): Promise<unknown>
}

let _client: InfisicalSdkClient | null = null

async function getClient(): Promise<InfisicalSdkClient> {
  if (_client) return _client
  const clientId = process.env.INFISICAL_CLIENT_ID
  const clientSecret = process.env.INFISICAL_CLIENT_SECRET
  if (!clientId || !clientSecret) {
    throw new Error(
      'INFISICAL_CLIENT_ID and INFISICAL_CLIENT_SECRET are required to instantiate the Infisical client.'
    )
  }
  const { InfisicalClient } = await import('@infisical/sdk')
  _client = new InfisicalClient({
    siteUrl: process.env.INFISICAL_SITE_URL ?? 'https://app.infisical.com',
    auth: {
      universalAuth: { clientId, clientSecret },
    },
  })
  return _client
}

function env(): string {
  return process.env.INFISICAL_ENVIRONMENT ?? 'dev'
}

function projectId(): string {
  const id = process.env.INFISICAL_PROJECT_ID
  if (!id) throw new Error('INFISICAL_PROJECT_ID is not set')
  return id
}

export async function writeSecret(key: string, value: string): Promise<void> {
  if (!isInfisicalConfigured()) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'Infisical is not configured in production. Set INFISICAL_CLIENT_ID, INFISICAL_CLIENT_SECRET, and INFISICAL_PROJECT_ID.'
      )
    }
    const store = loadLocalStore()
    if (!store.has(key) && store.size >= LOCAL_STORE_MAX_SIZE) {
      throw new Error(
        `Local secret store exceeded ${LOCAL_STORE_MAX_SIZE} entries. ` +
        'Configure Infisical or increase LOCAL_STORE_MAX_SIZE for local dev.'
      )
    }
    store.set(key, localEncrypt(value))
    persistLocalStore(store)
    return
  }
  const client = await getClient()
  const opts = { secretName: key, secretValue: value, environment: env(), projectId: projectId() }
  try {
    await client.createSecret(opts)
  } catch (e) {
    // Only fall back to update on conflict/duplicate-key errors (secret already exists).
    // Re-throw on network errors, auth failures, or unexpected errors so the caller is
    // not silently swallowing real failures.
    const isConflict = isConflictError(e)
    if (!isConflict) throw e
    await client.updateSecret(opts)
  }
}

/**
 * Returns true when an Infisical error indicates the secret already exists (409 / duplicate key).
 * The SDK may surface this as an HTTP status code on an error object, a status field,
 * or a message containing recognisable conflict keywords.
 */
function isConflictError(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false

  // Check top-level status codes
  if ('status' in e && (e as { status: unknown }).status === 409) return true
  if ('statusCode' in e && (e as { statusCode: unknown }).statusCode === 409) return true

  // Check nested response status codes
  if ('response' in e) {
    const resp = (e as { response: unknown }).response
    if (resp && typeof resp === 'object') {
      if ('status' in resp && (resp as { status: unknown }).status === 409) return true
      if ('statusCode' in resp && (resp as { statusCode: unknown }).statusCode === 409) return true
    }
  }

  // Check message for conflict keywords
  if ('message' in e && typeof (e as { message: unknown }).message === 'string') {
    const msg = ((e as { message: string }).message).toLowerCase()
    if (msg.includes('already exist') || msg.includes('conflict') || msg.includes('duplicate')) return true
  }

  return false
}

export async function readSecret(key: string): Promise<string> {
  if (!isInfisicalConfigured()) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'Infisical is not configured in production. Set INFISICAL_CLIENT_ID, INFISICAL_CLIENT_SECRET, and INFISICAL_PROJECT_ID.'
      )
    }
    const store = loadLocalStore()
    const blob = store.get(key)
    if (!blob) throw new Error(`Secret not found: ${key}`)
    return localDecrypt(blob)
  }
  const client = await getClient()
  const secret = await client.getSecret({
    secretName: key,
    environment: env(),
    projectId: projectId(),
  })
  return secret.secretValue
}

export async function deleteSecret(key: string): Promise<void> {
  if (!isInfisicalConfigured()) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'Infisical is not configured in production. Set INFISICAL_CLIENT_ID, INFISICAL_CLIENT_SECRET, and INFISICAL_PROJECT_ID.'
      )
    }
    const store = loadLocalStore()
    store.delete(key)
    persistLocalStore(store)
    return
  }
  const client = await getClient()
  await client.deleteSecret({
    secretName: key,
    environment: env(),
    projectId: projectId(),
  })
}
