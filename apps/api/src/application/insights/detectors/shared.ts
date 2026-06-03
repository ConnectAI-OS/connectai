// Shared detector helpers (M4). The workspace-scoped read over EMAIL_THREAD Episodes + the optional
// entity / summary refinement, used by both deterministic detectors. Typed Prisma reads only (the
// $extends tenancy backstop intercepts them; no $queryRaw, so no hand-scoping gap). DERIVED metadata
// only: direction enum, occurredAt (the durable lastMessageAt), messageCount, the breadcrumb. No raw
// body / subject / name is read.

import type { PrismaClient } from "@connectai/database";
import { runWithWorkspace } from "@connectai/database";
import type { Breadcrumb } from "./types.js";

/** The derived thread row a detector reasons over. All fields are derived / breadcrumb, no PII. */
export interface ThreadEpisode {
  readonly id: string;
  readonly provider: string;
  readonly externalId: string;
  /** occurredAt is the durable lastMessageAt for a thread Episode (brain-sinks refreshes it on re-sync). */
  readonly lastMessageAt: Date;
  readonly lastMessageDirection: "INBOUND" | "OUTBOUND" | null;
  readonly messageCount: number | null;
  readonly breadcrumb: Breadcrumb;
}

function asBreadcrumb(value: unknown): Breadcrumb {
  const v = (value ?? {}) as Record<string, unknown>;
  return {
    provider: typeof v["provider"] === "string" ? (v["provider"] as string) : "",
    externalId: typeof v["externalId"] === "string" ? (v["externalId"] as string) : "",
    ...(typeof v["permalink"] === "string" ? { permalink: v["permalink"] as string } : {}),
  };
}

/**
 * Load the workspace's EMAIL_THREAD Episodes that carry the derived direction signal. Workspace-
 * scoped (the where filter + runWithWorkspace satisfy the tenancy backstop). Only threads with a
 * non-null lastMessageDirection are returned (a thread ingested before M4's signal landed has a NULL
 * direction and is simply skipped: the conservative-bias rule, surface less rather than guess).
 */
export async function loadThreadEpisodes(args: {
  prisma: PrismaClient;
  workspaceId: string;
}): Promise<ThreadEpisode[]> {
  const { prisma, workspaceId } = args;
  const rows = await runWithWorkspace(workspaceId, () =>
    prisma.episode.findMany({
      where: { workspaceId, kind: "EMAIL_THREAD", lastMessageDirection: { not: null } },
      select: {
        id: true,
        provider: true,
        externalId: true,
        occurredAt: true,
        lastMessageDirection: true,
        messageCount: true,
        breadcrumb: true,
      },
    }),
  );
  return rows.map((r) => ({
    id: r.id,
    provider: r.provider,
    externalId: r.externalId,
    lastMessageAt: r.occurredAt,
    lastMessageDirection: r.lastMessageDirection,
    messageCount: r.messageCount,
    breadcrumb: asBreadcrumb(r.breadcrumb),
  }));
}

/**
 * Resolve the optional refinement for a thread episode: the latest EPISODE Summary id (the citation)
 * and a related DerivedEntity id (from a BrainFact provenance-linked to the episode, when one exists
 * and resolves to an external/customer/lead-ish entity). Both are REFINEMENTS, not gates: a thread
 * with no resolved entity / summary still surfaces (insights-and-queries.md "lead/customer when
 * resolvable"). Workspace-scoped reads.
 */
export async function resolveRefinement(args: {
  prisma: PrismaClient;
  workspaceId: string;
  episodeId: string;
}): Promise<{ relatedEntityId?: string; citationSummaryId?: string }> {
  const { prisma, workspaceId, episodeId } = args;
  return runWithWorkspace(workspaceId, async () => {
    const summary = await prisma.summary.findFirst({
      where: { workspaceId, episodeId, granularity: "EPISODE", supersededAt: null },
      orderBy: { createdAt: "desc" },
      select: { id: true, derivedEntityId: true },
    });
    // Prefer the summary's entity; else a fact's provenance entity for this episode.
    let relatedEntityId: string | undefined = summary?.derivedEntityId ?? undefined;
    if (!relatedEntityId) {
      const fact = await prisma.brainFact.findFirst({
        where: { workspaceId, episodeId, derivedEntityId: { not: null } },
        orderBy: { createdAt: "desc" },
        select: { derivedEntityId: true },
      });
      relatedEntityId = fact?.derivedEntityId ?? undefined;
    }
    return {
      ...(relatedEntityId ? { relatedEntityId } : {}),
      ...(summary?.id ? { citationSummaryId: summary.id } : {}),
    };
  });
}

/** Whole hours between two instants, floored (for the deterministic observation template). */
export function hoursBetween(from: Date, to: Date): number {
  return Math.floor((to.getTime() - from.getTime()) / (60 * 60 * 1000));
}

/** Whole days between two instants, floored. */
export function daysBetween(from: Date, to: Date): number {
  return Math.floor((to.getTime() - from.getTime()) / (24 * 60 * 60 * 1000));
}
