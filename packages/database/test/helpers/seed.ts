// Seed the minimal FK prerequisites for an ActionLedgerEntry / ProposedAction:
// a Workspace, a User, a ConnectorType, and a Connection. Runs without an ALS
// context so the tenancy backstop does not assert these setup writes.

import type { PrismaClient } from "../../src/index.js";

export interface SeededWorkspace {
  workspaceId: string;
  userId: string;
  connectionId: string;
}

export async function seedWorkspace(
  prisma: PrismaClient,
  label = "WS",
): Promise<SeededWorkspace> {
  const ws = await prisma.workspace.create({ data: { name: label } });
  const user = await prisma.user.create({
    data: {
      workspaceId: ws.id,
      authSubjectId: `subject-${ws.id}`,
      email: `${ws.id}@example.com`,
    },
  });
  const connectorType = await prisma.connectorType.create({
    data: {
      key: `gmail-${ws.id}`,
      mechanism: "API",
      capabilities: {},
      tosRisk: "LOW",
      displayName: "Gmail",
    },
  });
  const connection = await prisma.connection.create({
    data: {
      workspaceId: ws.id,
      connectorTypeId: connectorType.id,
      status: "READY",
      config: {},
    },
  });
  return {
    workspaceId: ws.id,
    userId: user.id,
    connectionId: connection.id,
  };
}
