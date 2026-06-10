// Prod-safe catalog seed: upserts ONLY the ConnectorType catalog (no demo Workspace/User), so it can
// run on prod boot after `prisma migrate deploy`. Without this the ConnectorType table is empty in a
// fresh prod DB, and the OAuth connect callback (which resolves the brain Connection's ConnectorType by
// key) silently creates no brain Connection, so the source never syncs. Idempotent: all upserts.
// No em dashes (CLAUDE.md).

import { PrismaClient } from '../src/generated/prisma/index.js';
import { seedConnectorCatalog } from '../src/connector-catalog.js';

const prisma = new PrismaClient();

seedConnectorCatalog(prisma)
  .then(async (keys) => {
    console.log('Connector catalog seeded:', keys.length, 'connector types');
    await prisma.$disconnect();
  })
  .catch(async (err) => {
    console.error('Connector catalog seed failed:', err);
    await prisma.$disconnect();
    process.exit(1);
  });
