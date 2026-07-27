-- Brain-graph read-path indexes (apps/api brain-graph service).
-- Episode: newest-N per workspace becomes an index walk, not a full top-N sort.
CREATE INDEX "Episode_workspaceId_occurredAt_idx" ON "Episode"("workspaceId", "occurredAt" DESC);

-- BrainFact: currently-valid approved facts by confidence, top-N stops at the cap.
CREATE INDEX "BrainFact_workspaceId_status_validTo_confidence_idx" ON "BrainFact"("workspaceId", "status", "validTo", "confidence" DESC);
