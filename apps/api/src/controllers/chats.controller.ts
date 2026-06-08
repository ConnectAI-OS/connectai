// Chats controller. Persists workspace-scoped Brain chat transcripts while
// reusing the existing query router for answer generation.

import type { PrismaClient } from "@connectai/database";
import { ChatMessageRole, Prisma } from "@connectai/database";
import type { ApiRequest, ApiResponse } from "../transport/types.js";
import type {
  DeleteChatSchema,
  GetChatSchema,
  GetChatsSchema,
  PostChatMessageSchema,
  PostChatSchema,
} from "../openapi/registry.js";
import { ERROR_CODE, STATUS } from "../constants.js";
import { toAppContext } from "../transport/context.js";
import { routeAndAnswer, type RoutedResult } from "../application/services/query/router.js";

type QueryAnswerSnapshot = {
  answer: string;
  citations: Array<{ statement: string; breadcrumb: unknown }>;
  freshness: RoutedResult["freshness"];
  coverage: RoutedResult["coverage"];
  declined: boolean;
  reason?: "no-grounding" | "coverage-limit" | "stale" | "ambiguous";
};

type ChatWithMessages = Prisma.ChatGetPayload<{
  include: { messages: { orderBy: { createdAt: "asc" } } };
}>;

function titleFromQuestion(question: string): string {
  const compact = question.replace(/\s+/g, " ").trim();
  if (compact.length <= 64) return compact;
  return `${compact.slice(0, 61)}...`;
}

function notFound() {
  return {
    code: ERROR_CODE.notFound,
    message: "Chat not found.",
    statusHint: STATUS.notFound,
  };
}

// Upper bound on a persisted question. QueryBodySchema only enforces min(1)
// (and is shared with POST /query), so the chats routes bound length here to
// avoid writing an unbounded TEXT row, and reject whitespace-only input (which
// passes min(1) before trimming) so we do not run an answer pass on "".
const MAX_QUESTION_LENGTH = 4000;

function badRequest(message: string) {
  return {
    code: ERROR_CODE.badRequest,
    message,
    statusHint: STATUS.badRequest,
  };
}

function normalizeQuestion(
  raw: string,
): { ok: true; value: string } | { ok: false; error: ReturnType<typeof badRequest> } {
  const value = raw.trim();
  if (!value) return { ok: false, error: badRequest("A question is required.") };
  if (value.length > MAX_QUESTION_LENGTH) {
    return { ok: false, error: badRequest(`A question must be ${MAX_QUESTION_LENGTH} characters or fewer.`) };
  }
  return { ok: true, value };
}

function toSnapshot(result: RoutedResult): QueryAnswerSnapshot {
  return {
    answer: result.answer,
    citations: result.citations.map((citation) => ({
      statement: citation.statement,
      breadcrumb: citation.breadcrumb,
    })),
    freshness: result.freshness,
    coverage: result.coverage,
    declined: result.declined,
    ...(result.declined ? { reason: result.reason } : {}),
  } as QueryAnswerSnapshot;
}

function mapChat(chat: ChatWithMessages) {
  const assistant = [...chat.messages].reverse().find((message) => message.role === ChatMessageRole.ASSISTANT);
  return {
    id: chat.id,
    title: chat.title,
    preview: assistant?.content ?? "",
    createdAt: chat.createdAt.toISOString(),
    updatedAt: chat.updatedAt.toISOString(),
    messages: chat.messages.map((message) => ({
      id: message.id,
      role: message.role,
      content: message.content,
      answerSnapshot: message.answerSnapshot as QueryAnswerSnapshot | null,
      createdAt: message.createdAt.toISOString(),
    })),
  };
}

async function loadChat(prisma: PrismaClient, workspaceId: string, id: string): Promise<ChatWithMessages | null> {
  return prisma.chat.findFirst({
    where: { id, workspaceId, deletedAt: null },
    include: { messages: { orderBy: { createdAt: "asc" } } },
  });
}

export function createChatsController(prisma: PrismaClient) {
  return {
    async list(req: ApiRequest<GetChatsSchema>): Promise<ApiResponse<GetChatsSchema>> {
      // The summary only needs the latest ASSISTANT message for the preview, so
      // fetch a single message per chat (via @@index([workspaceId, chatId, role,
      // createdAt])) rather than every message of every chat.
      const rows = await prisma.chat.findMany({
        where: { workspaceId: req.workspaceId, deletedAt: null },
        include: {
          messages: {
            where: { role: ChatMessageRole.ASSISTANT },
            orderBy: { createdAt: "desc" },
            take: 1,
          },
        },
        orderBy: { updatedAt: "desc" },
      });

      return {
        ok: true,
        data: {
          chats: rows.map((chat) => ({
            id: chat.id,
            title: chat.title,
            preview: chat.messages[0]?.content ?? "",
            createdAt: chat.createdAt.toISOString(),
            updatedAt: chat.updatedAt.toISOString(),
          })),
        },
      };
    },

    async create(req: ApiRequest<PostChatSchema>): Promise<ApiResponse<PostChatSchema>> {
      const normalized = normalizeQuestion(req.body.question);
      if (!normalized.ok) return { ok: false, error: normalized.error };
      const question = normalized.value;
      const routed = await routeAndAnswer(toAppContext(req), question);
      if (!routed.ok) {
        return { ok: false, error: routed.error };
      }

      const snapshot = toSnapshot(routed.data);
      const created = await prisma.chat.create({
        data: {
          workspaceId: req.workspaceId,
          title: titleFromQuestion(question),
          messages: {
            create: [
              {
                workspace: { connect: { id: req.workspaceId } },
                role: ChatMessageRole.USER,
                content: question,
              },
              {
                workspace: { connect: { id: req.workspaceId } },
                role: ChatMessageRole.ASSISTANT,
                content: snapshot.answer,
                answerSnapshot: snapshot as unknown as Prisma.InputJsonValue,
              },
            ],
          },
        },
        include: { messages: { orderBy: { createdAt: "asc" } } },
      });

      return { ok: true, data: mapChat(created) };
    },

    async get(req: ApiRequest<GetChatSchema>): Promise<ApiResponse<GetChatSchema>> {
      const chat = await loadChat(prisma, req.workspaceId, req.params.id);
      if (!chat) return { ok: false, error: notFound() };
      return { ok: true, data: mapChat(chat) };
    },

    async append(req: ApiRequest<PostChatMessageSchema>): Promise<ApiResponse<PostChatMessageSchema>> {
      // The existence guard and the update below are two statements, so a
      // concurrent soft-delete between them could append to a just-deleted chat.
      // Accepted edge: a workspace has a single privileged owner (engineering.md
      // SR-3), so there is no second actor to race; soft-delete retains the row
      // (the composite FK stays valid) and the appended messages are simply
      // hidden by the deletedAt filter on list/get. Not a tenancy concern:
      // workspaceId is in the composite key on every statement.
      const existing = await prisma.chat.findFirst({
        where: { id: req.params.id, workspaceId: req.workspaceId, deletedAt: null },
        select: { id: true },
      });
      if (!existing) return { ok: false, error: notFound() };

      const normalized = normalizeQuestion(req.body.question);
      if (!normalized.ok) return { ok: false, error: normalized.error };
      const question = normalized.value;
      const routed = await routeAndAnswer(toAppContext(req), question);
      if (!routed.ok) {
        return { ok: false, error: routed.error };
      }

      const snapshot = toSnapshot(routed.data);
      await prisma.chat.update({
        where: { id_workspaceId: { id: req.params.id, workspaceId: req.workspaceId } },
        data: {
          messages: {
            create: [
              {
                workspace: { connect: { id: req.workspaceId } },
                role: ChatMessageRole.USER,
                content: question,
              },
              {
                workspace: { connect: { id: req.workspaceId } },
                role: ChatMessageRole.ASSISTANT,
                content: snapshot.answer,
                answerSnapshot: snapshot as unknown as Prisma.InputJsonValue,
              },
            ],
          },
        },
      });

      const chat = await loadChat(prisma, req.workspaceId, req.params.id);
      if (!chat) return { ok: false, error: notFound() };
      return { ok: true, data: mapChat(chat) };
    },

    async delete(req: ApiRequest<DeleteChatSchema>): Promise<ApiResponse<DeleteChatSchema>> {
      const deletedAt = new Date();
      const updated = await prisma.chat.updateMany({
        where: { id: req.params.id, workspaceId: req.workspaceId, deletedAt: null },
        data: { deletedAt },
      });
      if (updated.count === 0) return { ok: false, error: notFound() };

      return {
        ok: true,
        data: { id: req.params.id, deletedAt: deletedAt.toISOString() },
      };
    },
  };
}
