// @cobrain/database public surface.
// Re-exports the generated Prisma client (types + enums) and a process-wide singleton.

export * from './generated/prisma/index.js'

import { PrismaClient } from './generated/prisma/index.js'

declare global {
  // eslint-disable-next-line no-var
  var __cobrainPrisma: PrismaClient | undefined
}

// Singleton: reuse one client across hot reloads / module re-evaluation.
export const prisma: PrismaClient = globalThis.__cobrainPrisma ?? new PrismaClient()

if (process.env['NODE_ENV'] !== 'production') {
  globalThis.__cobrainPrisma = prisma
}
