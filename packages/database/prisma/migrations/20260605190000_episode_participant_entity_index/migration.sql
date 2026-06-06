-- S3 recall perf: index the spreading-activation bridge-2 reverse join.
-- The recursive reachability CTE (spreading-activation.ts, bridge 2) joins
-- EpisodeParticipant by (workspaceId, participantEntityId) to walk a resolved
-- DerivedEntity back to its episodes. There was no index on participantEntityId, so
-- that join was a sequential scan INSIDE the recursion (a hub entity blew it up).
-- Additive + safe: a new btree index only, no data change. CONCURRENTLY is omitted
-- because Prisma migrate runs each file in a transaction (with zero users this is a
-- cheap blocking build anyway).
CREATE INDEX "EpisodeParticipant_workspaceId_participantEntityId_idx"
  ON "EpisodeParticipant" ("workspaceId", "participantEntityId");
