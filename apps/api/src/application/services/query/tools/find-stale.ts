// find_stale tool body (M2). Surfaces entities needing attention, parameterized
// by staleKind, with staleness measured relative to the SERVER as_of clock
// (ctx.now) for internal consistency (never a model-supplied "now"). thresholdDays
// is a parameterized interval.
//
//   COLD_LEAD : an OPEN deal/lead entity (DB kind LEAD or CUSTOMER) whose most
//               recent supporting episode (the latest occurredAt across its
//               facts' episodes) is older than the threshold. A closed/won deal
//               is NEVER cold: a fact stating the deal closed/won excludes the
//               entity (so closed pipeline does not nag). When an open lead has
//               NO known last-contact instant (no supporting episode carries an
//               occurredAt), it is treated as infinitely stale (always past the
//               threshold) and surfaced with `lastContactedAt: null` and
//               `staleForDays: null` (the duration is unknown, not -1): the
//               consumer renders "no known contact" rather than a bogus -1.
//   OVERDUE   : a currently-valid fact carrying a due/expected date in the past
//               (parsed from the statement); the threshold does not apply (a due
//               date is overdue the moment it passes).
//   UNANSWERED: an entity whose latest INBOUND episode is newer than its latest
//               OUTBOUND episode (we owe a reply) past the threshold. At MVP-0
//               the brain does not durably tag episode direction, so this kind
//               returns a typed not-modeled decline rather than a fabricated
//               list (honest: the signal is not in the brain yet).
//
// Scope from ctx.workspaceId, under the ALS context.

import { ok, err } from "@connectai/result";
import { BrainStatus, DerivedEntityKind } from "@connectai/database";
import { defineTool, type ToolMetadata } from "@connectai/tool-bus";
import { loadFreshness } from "../freshness.js";
import { getQueryPrisma } from "./runtime-deps.js";
import { findStaleSchema, QUERY_AUDIT, BRAIN_READ } from "./schemas.js";
import type { ToolCitation } from "./result-types.js";

// Words in a fact statement that mark a deal as closed (never cold).
const CLOSED_MARKERS = /\b(closed|won|lost|signed|completed|cancell?ed)\b/i;
// A loose date extractor for OVERDUE (ISO-ish dates in a derived statement).
const DATE_RE = /(\d{4}-\d{2}-\d{2})/;

export const findStaleToolBody: ToolMetadata = defineTool({
  name: "find_stale",
  kind: "QUERY",
  requirements: BRAIN_READ,
  description:
    "Surface entities needing attention (cold leads, overdue items, unanswered threads), parameterized. COLD_LEAD requires an open deal past the contact threshold.",
  inputSchema: findStaleSchema,
  audit: QUERY_AUDIT,
  requiresApproval: false,
  execute: async (input, ctx) => {
    // Staleness is measured relative to the SERVER clock at execute time (never
    // a model-supplied "now"). The dispatch binds the as_of clock out-of-band;
    // for the relational staleness scan the execute-time server clock is the
    // consistent reference.
    const now = new Date();
    // dispatchToolCall now parses + applies the zod schema defaults on BOTH the
    // trivial (dispatchQueryTool) and compiled paths, so `thresholdDays` / `limit`
    // arrive defaulted. The `??` fallbacks are kept as belt-and-suspenders so the
    // interval math / `take` can never become NaN even if a future caller reached
    // this body off the dispatch chokepoint.
    const thresholdDays = input.thresholdDays ?? 14;
    const limit = input.limit ?? 25;
    const thresholdMs = thresholdDays * 24 * 60 * 60 * 1000;
    const client = getQueryPrisma();
    const freshness = await loadFreshness(ctx.workspaceId, now, client);

    try {
      if (input.staleKind === "UNANSWERED") {
        return ok({
          declined: true as const,
          reason: "no-grounding" as const,
          detail:
            "Inbound/outbound thread direction is not durably modeled in the brain yet, " +
            "so UNANSWERED cannot be computed without fabricating. Reconnect / sync coverage will enable it.",
          items: [],
          citations: [],
          freshness,
        });
      }

      if (input.staleKind === "OVERDUE") {
        const facts = await client.brainFact.findMany({
          where: {
            workspaceId: ctx.workspaceId,
            status: BrainStatus.APPROVED,
            validTo: null,
            expiredAt: null,
          },
          select: { id: true, factKey: true, statement: true, derivedEntityId: true, breadcrumb: true },
          take: limit * 5,
        });
        const overdue = facts.filter((f) => {
          const m = DATE_RE.exec(f.statement);
          if (!m) return false;
          const d = new Date(m[1] as string);
          return !Number.isNaN(d.getTime()) && d.getTime() < now.getTime();
        });
        const items = overdue.slice(0, limit);
        const citations: ToolCitation[] = items.map((f) => ({
          id: f.id,
          statement: f.statement,
          breadcrumb: f.breadcrumb,
        }));
        return ok({
          staleKind: input.staleKind,
          items: items.map((f) => ({
            entityId: f.derivedEntityId,
            factKey: f.factKey,
            statement: f.statement,
            citation: f.breadcrumb,
          })),
          citations,
          freshness,
        });
      }

      // COLD_LEAD: open LEAD/CUSTOMER entities, latest supporting episode older
      // than the threshold, and not marked closed/won.
      const entities = await client.derivedEntity.findMany({
        where: {
          workspaceId: ctx.workspaceId,
          supersededAt: null,
          kind: { in: [DerivedEntityKind.LEAD, DerivedEntityKind.CUSTOMER] },
        },
        select: {
          id: true,
          entityKey: true,
          kind: true,
          breadcrumb: true,
          brainFacts: {
            // The nested relation read carries the workspaceId explicitly: the
            // $extends tenancy backstop asserts scope on nested reads too, so a
            // bare nested where is rejected under an ALS context.
            where: {
              workspaceId: ctx.workspaceId,
              status: BrainStatus.APPROVED,
              validTo: null,
              expiredAt: null,
            },
            select: {
              id: true,
              statement: true,
              breadcrumb: true,
              episode: { select: { occurredAt: true } },
            },
          },
        },
        take: limit * 5,
      });

      const items: Array<{
        entityId: string;
        entityKey: string;
        lastContactedAt: Date | null;
        // null = no known last-contact instant (infinitely stale, duration
        // unknown); a number = whole days since the last known contact.
        staleForDays: number | null;
        citation: unknown;
      }> = [];
      const citations: ToolCitation[] = [];

      for (const e of entities) {
        const closed = e.brainFacts.some((f) => CLOSED_MARKERS.test(f.statement));
        if (closed) continue; // a closed/won deal is never cold
        let lastContactedAt: Date | null = null;
        for (const f of e.brainFacts) {
          const occ = f.episode?.occurredAt ?? null;
          if (occ && (!lastContactedAt || occ > lastContactedAt)) lastContactedAt = occ;
        }
        const ageMs =
          lastContactedAt === null
            ? Number.POSITIVE_INFINITY
            : now.getTime() - lastContactedAt.getTime();
        if (ageMs >= thresholdMs) {
          items.push({
            entityId: e.id,
            entityKey: e.entityKey,
            lastContactedAt,
            staleForDays:
              lastContactedAt === null ? null : Math.floor(ageMs / (24 * 60 * 60 * 1000)),
            citation: e.breadcrumb,
          });
          // Cite a supporting fact (derived) when present, else the entity breadcrumb.
          const f = e.brainFacts[0];
          if (f) citations.push({ id: f.id, statement: f.statement, breadcrumb: f.breadcrumb });
        }
      }

      return ok({
        staleKind: input.staleKind,
        thresholdDays,
        items: items.slice(0, limit),
        citations,
        freshness,
      });
    } catch (e) {
      return err({
        code: "FIND_STALE_FAILED",
        message: "Stale-entity scan failed for the workspace.",
        statusHint: 500,
        details: { error: e instanceof Error ? e.message : String(e) },
      });
    }
  },
});
