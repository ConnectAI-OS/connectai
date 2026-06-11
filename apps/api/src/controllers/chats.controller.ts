// Chats controller. Persists workspace-scoped Brain chat transcripts while
// reusing the existing query router for answer generation.

import { randomUUID } from "node:crypto";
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
import { routeAndAnswer, isClarify, type RoutedResult, type RoutedDecline, type ChatTurn, type ClarifyOption } from "../application/services/query/router.js";

type QueryAnswerSnapshot = {
  answer: string;
  citations: Array<{ statement: string; breadcrumb: unknown }>;
  freshness: RoutedResult["freshness"];
  coverage: RoutedResult["coverage"];
  declined: boolean;
  // Single source of truth: the decline-reason union derives from the router's RoutedDecline,
  // so a new reason (e.g. "capability-gap") cannot silently drift out of the persisted snapshot.
  reason?: RoutedDecline["reason"];
  // S4: a clarify turn persists its variant + the option chips so the UI renders them and the NEXT
  // append can detect that the prior turn was a clarify (the one-clarify-per-turn bound).
  clarifying?: boolean;
  options?: ClarifyOption[];
  // S3 (D1): a best-effort answer's caveat must survive the persisted snapshot so the /brain caveat
  // banner renders on a reloaded thread (not only on the live response).
  caveat?: string;
  // S4: the per-provider drill-down options must survive the snapshot so the /brain "search deeper"
  // chips render on a reloaded thin-pass turn.
  drillDown?: Array<{ provider: string; displayName: string }>;
};

type ChatTurnSnapshot = {
  id: string;
  ordinal: number;
  question: string;
  answer: QueryAnswerSnapshot;
  userMessageId: string;
  assistantMessageId: string;
  createdAt: string;
  answeredAt: string;
};

type ChatWithMessages = Prisma.ChatGetPayload<{
  include: { messages: { orderBy: [{ turnOrdinal: "asc" }, { createdAt: "asc" }, { id: "asc" }] } };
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
const TURN_ORDINAL_RETRY_LIMIT = 3;

function badRequest(message: string) {
  return {
    code: ERROR_CODE.badRequest,
    message,
    statusHint: STATUS.badRequest,
  };
}

function isUniqueViolation(e: unknown): boolean {
  return (
    typeof e === "object" &&
    e !== null &&
    "code" in e &&
    (e as { code?: unknown }).code === "P2002"
  );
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
    ...(isClarify(result) ? { clarifying: true, options: [...result.options] } : {}),
    // S3 (D1): retain the best-effort caveat so the /brain banner renders from a reloaded snapshot.
    ...(!result.declined && "caveat" in result && result.caveat ? { caveat: result.caveat } : {}),
    // S4: retain the per-provider drill-down options so the /brain chips render from a reloaded snapshot.
    ...("drillDown" in result && result.drillDown && result.drillDown.length > 0
      ? { drillDown: result.drillDown.map((o) => ({ provider: o.provider, displayName: o.displayName })) }
      : {}),
  };
}

function compareMessages(a: ChatWithMessages["messages"][number], b: ChatWithMessages["messages"][number]): number {
  const ordinalA = a.turnOrdinal ?? Number.MAX_SAFE_INTEGER;
  const ordinalB = b.turnOrdinal ?? Number.MAX_SAFE_INTEGER;
  if (ordinalA !== ordinalB) return ordinalA - ordinalB;
  const timeA = a.createdAt.getTime();
  const timeB = b.createdAt.getTime();
  if (timeA !== timeB) return timeA - timeB;
  return a.id.localeCompare(b.id);
}

function buildExplicitTurns(messages: ChatWithMessages["messages"]): ChatTurnSnapshot[] {
  const groups = new Map<
    string,
    {
      ordinal: number;
      user?: ChatWithMessages["messages"][number];
      assistant?: ChatWithMessages["messages"][number];
    }
  >();

  for (const message of messages) {
    if (!message.turnId) continue;
    const group = groups.get(message.turnId) ?? {
      ordinal: message.turnOrdinal ?? Number.MAX_SAFE_INTEGER,
    };
    group.ordinal = Math.min(group.ordinal, message.turnOrdinal ?? Number.MAX_SAFE_INTEGER);
    if (message.role === ChatMessageRole.USER) group.user = message;
    if (message.role === ChatMessageRole.ASSISTANT && message.answerSnapshot) group.assistant = message;
    groups.set(message.turnId, group);
  }

  return [...groups.entries()]
    .flatMap(([id, group]) => {
      if (!group.user || !group.assistant?.answerSnapshot) return [];
      return [
        {
          id,
          ordinal: group.ordinal === Number.MAX_SAFE_INTEGER ? 0 : group.ordinal,
          question: group.user.content,
          answer: group.assistant.answerSnapshot as unknown as QueryAnswerSnapshot,
          userMessageId: group.user.id,
          assistantMessageId: group.assistant.id,
          createdAt: group.user.createdAt.toISOString(),
          answeredAt: group.assistant.createdAt.toISOString(),
        },
      ];
    })
    .sort((a, b) => {
      if (a.ordinal !== b.ordinal) return a.ordinal - b.ordinal;
      if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
      return a.userMessageId.localeCompare(b.userMessageId);
    });
}

function buildLegacyTurns(messages: ChatWithMessages["messages"]): ChatTurnSnapshot[] {
  const sorted = [...messages].sort(compareMessages);
  const usedAssistantIds = new Set<string>();
  const turns: ChatTurnSnapshot[] = [];

  for (const message of sorted) {
    if (message.role !== ChatMessageRole.USER) continue;
    const answer = sorted.find(
      (candidate) =>
        candidate.role === ChatMessageRole.ASSISTANT &&
        Boolean(candidate.answerSnapshot) &&
        !usedAssistantIds.has(candidate.id) &&
        compareMessages(message, candidate) <= 0,
    );
    if (!answer?.answerSnapshot) continue;
    usedAssistantIds.add(answer.id);
    turns.push({
      id: message.turnId ?? message.id,
      ordinal: message.turnOrdinal ?? turns.length,
      question: message.content,
      answer: answer.answerSnapshot as unknown as QueryAnswerSnapshot,
      userMessageId: message.id,
      assistantMessageId: answer.id,
      createdAt: message.createdAt.toISOString(),
      answeredAt: answer.createdAt.toISOString(),
    });
  }

  return turns;
}

function buildTurns(messages: ChatWithMessages["messages"]): ChatTurnSnapshot[] {
  const explicit = buildExplicitTurns(messages);
  const legacy = buildLegacyTurns(messages.filter((message) => !message.turnId));
  return [...legacy, ...explicit].sort((a, b) => {
    if (a.ordinal !== b.ordinal) return a.ordinal - b.ordinal;
    if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
    return a.userMessageId.localeCompare(b.userMessageId);
  });
}

async function appendTurn(
  prisma: PrismaClient,
  args: {
    chatId: string;
    workspaceId: string;
    question: string;
    snapshot: QueryAnswerSnapshot;
  },
): Promise<void> {
  const turnId = randomUUID();
  for (let attempt = 0; attempt < TURN_ORDINAL_RETRY_LIMIT; attempt += 1) {
    const turnOrdinal = await prisma.chatMessage.count({
      where: { chatId: args.chatId, workspaceId: args.workspaceId, role: ChatMessageRole.USER },
    });
    try {
      await prisma.chat.update({
        where: { id_workspaceId: { id: args.chatId, workspaceId: args.workspaceId } },
        data: {
          messages: {
            create: [
              {
                workspace: { connect: { id: args.workspaceId } },
                turnId,
                turnOrdinal,
                role: ChatMessageRole.USER,
                content: args.question,
              },
              {
                workspace: { connect: { id: args.workspaceId } },
                turnId,
                turnOrdinal,
                role: ChatMessageRole.ASSISTANT,
                content: args.snapshot.answer,
                answerSnapshot: args.snapshot as unknown as Prisma.InputJsonValue,
              },
            ],
          },
        },
      });
      return;
    } catch (err) {
      if (!isUniqueViolation(err) || attempt === TURN_ORDINAL_RETRY_LIMIT - 1) {
        throw err;
      }
    }
  }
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
      turnId: message.turnId,
      turnOrdinal: message.turnOrdinal,
      role: message.role,
      content: message.content,
      answerSnapshot: message.answerSnapshot as QueryAnswerSnapshot | null,
      createdAt: message.createdAt.toISOString(),
    })),
    turns: buildTurns(chat.messages),
  };
}

async function loadChat(prisma: PrismaClient, workspaceId: string, id: string): Promise<ChatWithMessages | null> {
  return prisma.chat.findFirst({
    where: { id, workspaceId, deletedAt: null },
    include: { messages: { orderBy: [{ turnOrdinal: "asc" }, { createdAt: "asc" }, { id: "asc" }] } },
  });
}

// S3: the chat's prior turns as the minimal { question, answer } shape the router threads. Built ONLY
// from the RLS-scoped transcript already loaded here (Invariant 5: server-populated, never from caller
// input). The answer TEXT only, no prior-turn evidence (the S2 minimization rule). The router caps to
// the last N and ignores them entirely in oneshot mode.
function priorTurnsFromChat(chat: ChatWithMessages): ChatTurn[] {
  return buildTurns(chat.messages).map((t) => ({ question: t.question, answer: t.answer.answer }));
}

// S4: was the immediately-prior turn a clarify? Read from the last built turn's persisted snapshot, so
// the one-clarify-per-turn bound is server-derived (never client-supplied). False on an empty chat.
function lastTurnWasClarify(chat: ChatWithMessages): boolean {
  const turns = buildTurns(chat.messages);
  const last = turns[turns.length - 1];
  return last?.answer.clarifying === true;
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
      const turnId = randomUUID();
      const created = await prisma.chat.create({
        data: {
          workspaceId: req.workspaceId,
          title: titleFromQuestion(question),
          messages: {
            create: [
              {
                workspace: { connect: { id: req.workspaceId } },
                turnId,
                turnOrdinal: 0,
                role: ChatMessageRole.USER,
                content: question,
              },
            ],
          },
        },
        include: { messages: { orderBy: [{ turnOrdinal: "asc" }, { createdAt: "asc" }, { id: "asc" }] } },
      });

      // S4: forward a drill-down provider scope ("search deeper in X") so /brain scopes like /ask. No
      // scope = the original 2-arg call (byte-identical default behavior).
      const routed =
        req.body.sourceTypes && req.body.sourceTypes.length > 0
          ? await routeAndAnswer(toAppContext(req), question, { pinnedSourceTypes: req.body.sourceTypes })
          : await routeAndAnswer(toAppContext(req), question);
      if (!routed.ok) {
        return { ok: false, error: routed.error };
      }

      const snapshot = toSnapshot(routed.data);
      await prisma.chat.update({
        where: { id_workspaceId: { id: created.id, workspaceId: req.workspaceId } },
        data: {
          messages: {
            create: {
              workspace: { connect: { id: req.workspaceId } },
              turnId,
              turnOrdinal: 0,
              role: ChatMessageRole.ASSISTANT,
              content: snapshot.answer,
              answerSnapshot: snapshot as unknown as Prisma.InputJsonValue,
            },
          },
        },
      });

      const chat = await loadChat(prisma, req.workspaceId, created.id);
      if (!chat) return { ok: false, error: notFound() };
      return { ok: true, data: mapChat(chat) };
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
      // Load the existing chat WITH its messages: the same query proves existence AND yields the prior
      // turns the router threads (S3). priorTurns is therefore server-populated from the RLS-scoped
      // transcript ONLY; the request body carries just `question`, so no client-supplied prior context
      // can reach the router (Invariant 5).
      const existing = await loadChat(prisma, req.workspaceId, req.params.id);
      if (!existing) return { ok: false, error: notFound() };
      const priorTurns = priorTurnsFromChat(existing);
      const priorTurnWasClarify = lastTurnWasClarify(existing);

      const normalized = normalizeQuestion(req.body.question);
      if (!normalized.ok) return { ok: false, error: normalized.error };
      const question = normalized.value;
      const routed = await routeAndAnswer(toAppContext(req), question, {
        priorTurns,
        priorTurnWasClarify,
        // S4: forward a drill-down provider scope ("search deeper in X") so /brain scopes like /ask.
        ...(req.body.sourceTypes && req.body.sourceTypes.length > 0
          ? { pinnedSourceTypes: req.body.sourceTypes }
          : {}),
      });
      if (!routed.ok) {
        return { ok: false, error: routed.error };
      }

      const snapshot = toSnapshot(routed.data);
      await appendTurn(prisma, {
        chatId: req.params.id,
        workspaceId: req.workspaceId,
        question,
        snapshot,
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
