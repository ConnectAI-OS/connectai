import { prisma } from '@connectai/database'
import { z } from 'zod'
import { writeSecret, readSecret, deleteSecret } from './infisical-client'
import type { CredentialType } from '@connectai/database'

/** Validates the shape returned by parsing a stored credential secret. */
const CredentialPayloadSchema = z.record(z.string(), z.unknown())

export class CredentialNotFoundError extends Error {
  constructor(workspaceId: string, label: string) {
    super(`Credential not found: workspaceId=${workspaceId} label=${label}`)
    this.name = 'CredentialNotFoundError'
  }
}

export async function saveCredential(
  workspaceId: string,
  label: string,
  type: CredentialType,
  payload: Record<string, unknown>
) {
  // Check if the credential already exists to reliably distinguish CREATE vs UPDATE
  const existing = await prisma.credential.findUnique({
    where: { workspaceId_label: { workspaceId, label } },
    select: { id: true },
  })

  // Upsert the metadata record (no encryptedValue in DB)
  const credential = await prisma.credential.upsert({
    where: { workspaceId_label: { workspaceId, label } },
    create: { workspaceId, label, type },
    update: { type },
    select: { id: true, label: true, type: true, createdAt: true },
  })

  // Write the plaintext value to Infisical keyed by credential ID.
  // On failure, compensate by deleting the DB record — but only if the upsert
  // was a CREATE (new row). If it was an UPDATE, the row existed before and
  // deleting it would destroy previously valid data.
  try {
    await writeSecret(`cred_${credential.id}`, JSON.stringify(payload))
  } catch (writeErr) {
    if (!existing) {
      try { await prisma.credential.delete({ where: { id: credential.id, workspaceId } }) } catch { /* ignore cleanup failures */ }
    }
    throw writeErr
  }

  return credential
}

export async function getCredential(
  workspaceId: string,
  label: string
): Promise<Record<string, unknown> | null> {
  const cred = await prisma.credential.findFirst({
    where: { workspaceId, label },
    select: { id: true },
  })
  if (!cred) return null

  try {
    const raw = await readSecret(`cred_${cred.id}`)
    return CredentialPayloadSchema.parse(JSON.parse(raw))
  } catch (e) {
    throw new Error(
      `Failed to read credential "${label}" for workspace ${workspaceId}: ${e instanceof Error ? e.message : String(e)}`
    )
  }
}

export async function deleteCredential(id: string, workspaceId: string): Promise<void> {
  // Delete the DB row first. If the subsequent Infisical deletion fails, we are
  // left with an orphaned Infisical secret — which is harmless. The reverse
  // (deleting Infisical first) risks a DB row pointing to a missing secret,
  // causing silent data loss on reads if the DB delete then fails.
  await prisma.credential.delete({ where: { id, workspaceId } })
  await deleteSecret(`cred_${id}`)
}

export async function listCredentials(workspaceId: string) {
  return prisma.credential.findMany({
    where: { workspaceId },
    select: { id: true, label: true, type: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  })
}
