// Query controller (M2). POST /query -> routeAndAnswer.
//
// workspaceId is bound from the verified session (the auth hook stashed it on
// the ApiRequest, SR-1), NEVER from the request body. The body carries only
// { question }. The controller builds the AppContext from the request and calls
// the query ROUTER (routeAndAnswer), which classifies intent, dispatches the
// chosen tool(s) through the tool-bus binding under the ALS context, composes a
// grounded answer (or a typed decline), and stamps freshness + coverage. The
// controller maps the routed result (answer or decline) to the extended
// QueryDataSchema.

import type { ApiRequest, ApiResponse } from "../transport/types.js";
import { toAppContext } from "../transport/context.js";
import { appErr } from "../transport/result.js";
import { routeAndAnswer, isClarify } from "../application/services/query/router.js";
import type { PostQuerySchema } from "../openapi/registry.js";

export function createQueryController() {
  return {
    async answerQuestion(
      req: ApiRequest<PostQuerySchema>,
    ): Promise<ApiResponse<PostQuerySchema>> {
      const ctx = toAppContext(req);

      // S4: an optional per-provider drill-down scope ("search deeper in X") pins the semantic_search
      // source scope so the answer deepens a single provider deterministically.
      const result = await routeAndAnswer(ctx, req.body.question, {
        ...(req.body.sourceTypes && req.body.sourceTypes.length > 0
          ? { pinnedSourceTypes: req.body.sourceTypes }
          : {}),
      });
      if (!result.ok) {
        return appErr(result.error);
      }

      const r = result.data;
      return {
        ok: true,
        data: {
          answer: r.answer,
          citations: r.citations.map((c) => ({
            statement: c.statement,
            breadcrumb: c.breadcrumb,
          })),
          freshness: r.freshness,
          coverage: r.coverage,
          declined: r.declined,
          ...(r.declined ? { reason: r.reason } : {}),
          // S3 (D1): a best-effort-with-caveat answer carries the fixed caveat sentence (load-bearing UI).
          ...(!r.declined && "caveat" in r && r.caveat ? { caveat: r.caveat } : {}),
          // S4: per-provider drill-down options on a thin terminal state (caveat answer / no-grounding).
          ...("drillDown" in r && r.drillDown && r.drillDown.length > 0 ? { drillDown: [...r.drillDown] } : {}),
          // POST /query always runs the loop (CON-40a: the oneshot kill-switch was removed), so an
          // ambiguous question can clarify; surface the variant + chips so the consumer can render them.
          // The WEB rendering of a clarify (chips, question bubble, no freshness chrome) is owned by the
          // web surface; POST /query just forwards the structured options.
          ...(isClarify(r) ? { clarifying: true, options: [...r.options] } : {}),
        },
      };
    },
  };
}
