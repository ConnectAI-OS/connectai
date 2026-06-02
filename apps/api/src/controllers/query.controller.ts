// Query controller (stage/queryable-demo). POST /query -> answerQuestion.
//
// workspaceId is bound from the verified session (the auth hook stashed it on
// the ApiRequest, SR-1), NEVER from the request body. The body carries only
// { question }. The controller builds the AppContext from the request and
// dispatches the `answer_question` tool through the tool-bus binding under the
// ALS context (so the F1-scoped prisma in the tool body sees the active tenant),
// then maps the AppResult to the transport ApiResponse.

import type { ApiRequest, ApiResponse } from "../transport/types.js";
import { toAppContext } from "../transport/context.js";
import { appErr } from "../transport/result.js";
import { dispatchQueryTool } from "../application/services/query/tool-bus-binding.js";
import {
  ANSWER_QUESTION_TOOL_NAME,
  type AnswerQuestionResult,
} from "../application/services/query/answer-question-tool.js";
import type { PostQuerySchema } from "../openapi/registry.js";

export function createQueryController() {
  return {
    async answerQuestion(
      req: ApiRequest<PostQuerySchema>,
    ): Promise<ApiResponse<PostQuerySchema>> {
      const ctx = toAppContext(req);

      const result = await dispatchQueryTool(ctx, ANSWER_QUESTION_TOOL_NAME, {
        question: req.body.question,
      });

      if (!result.ok) {
        return appErr(result.error);
      }

      const data = result.data as AnswerQuestionResult;
      return {
        ok: true,
        data: {
          answer: data.answer,
          citations: data.citations.map((c) => ({
            statement: c.statement,
            breadcrumb: c.breadcrumb,
          })),
          factsConsidered: data.factsConsidered,
        },
      };
    },
  };
}
