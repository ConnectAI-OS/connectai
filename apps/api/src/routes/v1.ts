import type { FastifyPluginAsync } from "fastify";
import {
  answerEnvelopeSchema,
  brainFactSchema,
  brainUpdateProposalSchema,
  connectionSummarySchema,
  insightActionCardSchema,
  ledgerEntrySchema,
  liveWorkItemSchema,
  procedureVersionSchema,
  workspaceSummarySchema
} from "@cobrain/contracts";
import {
  mockAnswer,
  mockBrainFacts,
  mockBrainUpdateProposals,
  mockConnections,
  mockInsightCards,
  mockLedgerEntries,
  mockLiveWorkItems,
  mockProcedureVersions,
  mockWorkspaceSummary
} from "@cobrain/fixtures";
import { ok } from "../envelope";

export const v1Routes: FastifyPluginAsync = async (app) => {
  app.get("/v1/workspace", async (request) => {
    const workspace = workspaceSummarySchema.parse({
      ...mockWorkspaceSummary,
      id: request.workspaceContext.workspaceId
    });
    return ok(workspace);
  });

  app.get("/v1/connections", async () => ok(mockConnections.map((item) => connectionSummarySchema.parse(item))));

  app.get("/v1/answers/sample", async () => ok(answerEnvelopeSchema.parse(mockAnswer)));

  app.get("/v1/insights", async () => ok(mockInsightCards.map((item) => insightActionCardSchema.parse(item))));

  app.get("/v1/ledger", async () => ok(mockLedgerEntries.map((item) => ledgerEntrySchema.parse(item))));

  app.get("/v1/brain/facts", async () => ok(mockBrainFacts.map((item) => brainFactSchema.parse(item))));

  app.get("/v1/brain/procedures", async () =>
    ok(mockProcedureVersions.map((item) => procedureVersionSchema.parse(item)))
  );

  app.get("/v1/brain/update-proposals", async () =>
    ok(mockBrainUpdateProposals.map((item) => brainUpdateProposalSchema.parse(item)))
  );

  app.get("/v1/live-work", async () => ok(mockLiveWorkItems.map((item) => liveWorkItemSchema.parse(item))));
};

