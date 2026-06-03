// lookup_policy tool body (M2). Resolves a procedural/policy question to the ONE
// current authoritative ProceduralRecord (isCurrent = true, open validTo, in
// scope) matching the topic. Returns exactly one record with its
// confirmationStatus (the record `status`).
//
// GROUND-OR-DECLINE (SR-5): a policy/procedure defaults to requiring owner
// confirmation before it is authoritative. When NO confirmed current version
// exists for the topic, this DECLINES with texture rather than promoting a raw
// episode mention or a proposed (unconfirmed) draft to an answer. It never
// fabricates a policy.
//
// Scope from ctx.workspaceId, under the ALS context.

import { ok, err } from "@connectai/result";
import { BrainStatus, type Prisma } from "@connectai/database";
import { defineTool, type ToolMetadata } from "@connectai/tool-bus";
import { loadFreshness } from "../freshness.js";
import { getQueryPrisma } from "./runtime-deps.js";
import { lookupPolicySchema, QUERY_AUDIT, BRAIN_READ } from "./schemas.js";
import type { ToolCitation } from "./result-types.js";

export const lookupPolicyToolBody: ToolMetadata = defineTool({
  name: "lookup_policy",
  kind: "QUERY",
  requirements: BRAIN_READ,
  description:
    "Resolve a procedural or policy question to the single current authoritative version with its source. Declines (ground-or-decline) if no confirmed authoritative version exists.",
  inputSchema: lookupPolicySchema,
  audit: QUERY_AUDIT,
  requiresApproval: false,
  execute: async (input, ctx) => {
    const client = getQueryPrisma();
    const freshness = await loadFreshness(ctx.workspaceId, new Date(), client);

    // Match the topic against the procedureKey and the title/statement text.
    const where: Prisma.ProceduralRecordWhereInput = {
      workspaceId: ctx.workspaceId,
      isCurrent: true,
      validTo: null,
      OR: [
        { procedureKey: { contains: input.topic, mode: "insensitive" } },
        { title: { contains: input.topic, mode: "insensitive" } },
        { statement: { contains: input.topic, mode: "insensitive" } },
      ],
    };

    try {
      const candidates = await client.proceduralRecord.findMany({
        where,
        select: {
          id: true,
          procedureKey: true,
          title: true,
          statement: true,
          status: true,
          validFrom: true,
          breadcrumb: true,
        },
        orderBy: { validFrom: "desc" },
      });

      // Only a CONFIRMED (APPROVED) current version is authoritative (SR-5).
      const confirmed = candidates.find((c) => c.status === BrainStatus.APPROVED);
      if (!confirmed) {
        const hadUnconfirmed = candidates.length > 0;
        return ok({
          declined: true as const,
          reason: "no-grounding" as const,
          detail: hadUnconfirmed
            ? `A draft policy on ${JSON.stringify(input.topic)} exists but is not owner-confirmed, so it is not authoritative.`
            : `No confirmed policy on ${JSON.stringify(input.topic)} is on record.`,
          citations: [],
          freshness,
        });
      }

      const citations: ToolCitation[] = [
        { id: confirmed.id, statement: confirmed.statement, breadcrumb: confirmed.breadcrumb },
      ];
      return ok({
        policy: {
          id: confirmed.id,
          procedureKey: confirmed.procedureKey,
          title: confirmed.title,
          statement: confirmed.statement,
          confirmationStatus: confirmed.status,
          validFrom: confirmed.validFrom,
          citation: confirmed.breadcrumb,
        },
        citations,
        freshness,
      });
    } catch (e) {
      return err({
        code: "LOOKUP_POLICY_FAILED",
        message: "Policy lookup failed for the workspace.",
        statusHint: 500,
        details: { error: e instanceof Error ? e.message : String(e) },
      });
    }
  },
});
