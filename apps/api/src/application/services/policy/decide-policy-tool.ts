// decide_policy tool body (M10, AC-7, agent parity). The tool-bus path that maps
// 1:1 to the POST /policies/:id/decision route: BOTH call the same shared
// decidePolicy service, so the agent loop can confirm/edit/reject a derived policy
// draft exactly as the UI does (PLAN.md section 2: every UI mutation maps to an
// api/tool-bus path; there is no UI-only learning state).
//
// It is an ACTION (it promotes a draft to the authoritative version and writes the
// supersession chain), but requiresApproval:false: confirming a derived policy IS
// the owner's approval act, an administrative brain-management decision the owner /
// agent invokes directly, NOT a customer-communication send (those stay
// approval-gated). The audit stage records the action verb + the procedure id (no
// statement body, no PII).
//
// SCOPE (SR-1): scope is read from ctx.workspaceId (the session/run-bound tenant),
// NEVER a model argument. The model supplies only the procedureId + decision (+ an
// editedStatement on EDIT).
//
// No em dashes (CLAUDE.md).

import { z } from "zod";
import { defineTool, type ToolMetadata } from "@connectai/tool-bus";
import { getQueryPrisma } from "../query/tools/runtime-deps.js";
import { decidePolicy, type PolicyDecision } from "./decide-policy.js";

export const decidePolicySchema = {
  procedureId: z.string().min(1),
  // CONFIRM/EDIT/REJECT decide a PROPOSED draft; REVERT (B5) undoes a confirmed
  // (APPROVED current) learning, restoring the prior version if one exists.
  decision: z.enum(["CONFIRM", "EDIT", "REJECT", "REVERT"]),
  // Required only when decision === 'EDIT': the owner's authoritative wording.
  editedStatement: z.string().min(1).optional(),
} as const;

export const decidePolicyToolBody: ToolMetadata = defineTool({
  name: "decide_policy",
  kind: "ACTION",
  requirements: { capability: "action.write", access: "WRITE" },
  description:
    "Confirm, edit, reject, or revert a derived policy/procedure. CONFIRM makes a PROPOSED draft the authoritative current version; EDIT replaces it with the owner's wording; REJECT discards it; REVERT undoes a confirmed (APPROVED current) learning and restores the prior version if one exists. Only after CONFIRM/EDIT does lookup_policy answer with the policy.",
  inputSchema: decidePolicySchema,
  audit: {
    // An internal brain-management action (no external provider): externalSystem
    // is null. The verb is UPDATE (it promotes/supersedes a brain record).
    externalSystem: null,
    verbInferrer: () => "UPDATE",
    // The procedure id is the entity the action targets (no statement, no PII).
    entityIdInferrer: (output) => {
      const o = (output ?? {}) as Record<string, unknown>;
      const id = o["procedureId"] ?? o["currentId"];
      return typeof id === "string" ? id : null;
    },
  },
  requiresApproval: false,
  execute: async (input, ctx) => {
    const prisma = getQueryPrisma();
    const args = input as {
      procedureId: string;
      decision: PolicyDecision;
      editedStatement?: string;
    };
    return decidePolicy(prisma, {
      procedureId: args.procedureId,
      decision: args.decision,
      ...(args.editedStatement !== undefined
        ? { editedStatement: args.editedStatement }
        : {}),
      workspaceId: ctx.workspaceId,
    });
  },
});
