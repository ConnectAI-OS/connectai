// Idempotent DEV seed for ConnectAI MVP-0.
// Seeds one demo Workspace, one privileged OWNER User, and the full ConnectorType catalog. The catalog
// itself lives in connector-catalog.ts (seedConnectorCatalog) so prod can seed it WITHOUT the demo
// Workspace/User this file also creates. Re-runnable: all writes are upserts.

import {
  PrismaClient,
  UserRole,
} from '../src/generated/prisma/index.js';
import { seedConnectorCatalog } from '../src/connector-catalog.js';

const prisma = new PrismaClient();

const WORKSPACE_ID = 'wsp_seed_default';
const USER_ID = 'usr_seed_owner';

async function main(): Promise<void> {
  const workspace = await prisma.workspace.upsert({
    where: { id: WORKSPACE_ID },
    update: { name: 'ConnectAI Dev Workspace' },
    create: {
      id: WORKSPACE_ID,
      name: 'ConnectAI Dev Workspace',
    },
  });

  const user = await prisma.user.upsert({
    where: { authSubjectId: 'dev-owner-subject' },
    update: { email: 'fastpuma21@gmail.com', role: UserRole.OWNER },
    create: {
      id: USER_ID,
      workspaceId: workspace.id,
      authSubjectId: 'dev-owner-subject',
      email: 'fastpuma21@gmail.com',
      role: UserRole.OWNER,
    },
  });

  const connectorTypes = await seedConnectorCatalog(prisma);

  console.log('Seed complete:', {
    workspace: workspace.id,
    user: user.id,
    connectorTypes,
  });
}

main()
  .then(async () => {
    await prisma.$disconnect();
  })
  .catch(async (err) => {
    console.error(err);
    await prisma.$disconnect();
    process.exit(1);
  });
