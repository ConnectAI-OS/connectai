// Coverage / freshness (M3; INGESTION section 6; ADR-5/ADR-7). What is answerable NOW vs after
// backfill, plus the "as of last completed sync" value the M2 query layer reads to stamp every
// answer. The brain serves data as of the last completed sync; freshness + coverage are surfaced,
// not hidden (ADR-5: scheduled re-sync, not real-time).
//
//   - lastSyncAt:          "as of last completed sync" (the freshness stamp).
//   - coverageWindowStart: how far back the brain has synthesized (the cold-start window start until
//     backfill widens it). The answer surface says "answerable from <date>".
//   - coverageState:       RECENT_WINDOW (only the cold-start window is synthesized) vs BACKFILLED
//     (full history synthesized). Aggregated from the connection's episodes.
//   - status:              the connection lifecycle (READY / ACTION_REQUIRED / ...), so a stale
//     connection's answers can be flagged.
//
// The same value is exposed via the F6 tool bus (a read-side connection_freshness tool) so M2/M5 and
// the UI read it the same way the rest of the loop reads tools (PLAN.md section 2).
//
// PRIVACY: coverage reads only Connection metadata + an Episode coverageState aggregate. No bodies.
// TENANCY: getCoverage runs inside runWithWorkspace; the tool binds workspaceId out-of-band (SR-1).

import type { PrismaClient } from "@connectai/database";
import { runWithWorkspace } from "@connectai/database";
import { z } from "zod";
import { ok, err } from "@connectai/result";
import { defineTool, registerToolIfAbsent, type ToolMetadata } from "@connectai/tool-bus";

export interface Coverage {
  lastSyncAt: Date | null;
  coverageWindowStart: Date | null;
  // The aggregate coverage state for the connection: BACKFILLED only once every synthesized episode
  // is BACKFILLED; otherwise RECENT_WINDOW.
  coverageState: "RECENT_WINDOW" | "BACKFILLED";
  status: string;
}

// Read the coverage / freshness for a connection. Workspace-scoped (the $extends backstop requires
// it). coverageState aggregates the connection's episodes: BACKFILLED iff there are episodes AND
// none is still RECENT_WINDOW.
export async function getCoverage(args: {
  prisma: PrismaClient;
  workspaceId: string;
  connectionId: string;
}): Promise<Coverage | null> {
  return runWithWorkspace(args.workspaceId, async () => {
    const connection = await args.prisma.connection.findFirst({
      where: { id: args.connectionId, workspaceId: args.workspaceId },
      select: { lastSyncAt: true, coverageWindowStart: true, status: true },
    });
    if (!connection) return null;

    const [total, recent] = await Promise.all([
      args.prisma.episode.count({
        where: { workspaceId: args.workspaceId, connectionId: args.connectionId },
      }),
      args.prisma.episode.count({
        where: {
          workspaceId: args.workspaceId,
          connectionId: args.connectionId,
          coverageState: "RECENT_WINDOW",
        },
      }),
    ]);
    const coverageState: Coverage["coverageState"] =
      total > 0 && recent === 0 ? "BACKFILLED" : "RECENT_WINDOW";

    return {
      lastSyncAt: connection.lastSyncAt,
      coverageWindowStart: connection.coverageWindowStart,
      coverageState,
      status: connection.status,
    };
  });
}

// Build the read-side connection_freshness tool metadata. workspaceId is bound out-of-band (never a
// model argument, SR-1); the model passes only the connectionId. The execute reads getCoverage and
// returns the freshness/coverage stamp the answer surface carries.
export function buildConnectionFreshnessTool(prisma: PrismaClient): ToolMetadata {
  return defineTool({
    name: "connection_freshness",
    kind: "QUERY",
    requirements: { capability: "brain.read", access: "READ" },
    description:
      "Return how fresh and how complete a connected source is: the last completed sync time (data is as of this instant), how far back the brain has synthesized (coverage window start), whether backfill is complete (coverage state), and the connection status. The query layer reads this to stamp 'as of last completed sync' and 'coverage so far' on every answer.",
    inputSchema: {
      connectionId: z.string().min(1),
    },
    audit: {
      externalSystem: null,
      verbInferrer: () => "QUERY",
      entityIdInferrer: () => null,
    },
    requiresApproval: false,
    // execute(input, ctx): ctx.workspaceId is bound out-of-band by the dispatch pipeline (SR-1); the
    // model supplies only connectionId. Returns AppResult (the pipeline wraps a throw).
    execute: async (input, ctx) => {
      const connectionId = input.connectionId;
      const workspaceId = ctx.workspaceId;
      if (!workspaceId || !connectionId) {
        return err({
          code: "CONNECTION_FRESHNESS_BAD_SCOPE",
          message: "connection_freshness requires an out-of-band workspaceId and a connectionId",
          statusHint: 400,
        });
      }
      const coverage = await getCoverage({ prisma, workspaceId, connectionId });
      if (!coverage) {
        return err({
          code: "CONNECTION_NOT_FOUND",
          message: "connection not found",
          statusHint: 404,
        });
      }
      return ok({
        lastSyncAt: coverage.lastSyncAt ? coverage.lastSyncAt.toISOString() : null,
        coverageWindowStart: coverage.coverageWindowStart
          ? coverage.coverageWindowStart.toISOString()
          : null,
        coverageState: coverage.coverageState,
        status: coverage.status,
      });
    },
  });
}

// Register the connection_freshness tool on the F6 bus (idempotent). M2/M5 and the UI read coverage
// through this tool so they read it the same way as every other tool.
export function registerConnectionFreshnessTool(prisma: PrismaClient): void {
  registerToolIfAbsent(buildConnectionFreshnessTool(prisma));
}
