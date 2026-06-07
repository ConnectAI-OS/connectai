import { describe, expect, it, beforeEach, vi } from "vitest";
import type { PrismaClient } from "@connectai/database";
import { ChatMessageRole } from "@connectai/database";
import type { ApiRequest } from "../../src/transport/types.js";

const routeAndAnswer = vi.fn();

vi.mock("../../src/application/services/query/router.js", () => ({
  routeAndAnswer,
}));

const { createChatsController } = await import("../../src/controllers/chats.controller.js");

const now = new Date("2026-06-06T00:00:00.000Z");

function answerResult(answer = "Customers can request a refund within 30 days.") {
  return {
    ok: true,
    data: {
      answer,
      citations: [{ statement: "Refunds are available within 30 days.", breadcrumb: { provider: "gmail" } }],
      freshness: {
        label: "as of Jun 6, 2026",
        pending: false,
        asOfClock: now,
        perSource: [],
      },
      coverage: { earliestCovered: null, backfilling: false },
      declined: false,
    },
  };
}

function chatRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "chat_1",
    workspaceId: "wsp_1",
    title: "What is our refund policy?",
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    messages: [
      {
        id: "msg_user",
        workspaceId: "wsp_1",
        chatId: "chat_1",
        role: ChatMessageRole.USER,
        content: "What is our refund policy?",
        answerSnapshot: null,
        createdAt: now,
      },
      {
        id: "msg_assistant",
        workspaceId: "wsp_1",
        chatId: "chat_1",
        role: ChatMessageRole.ASSISTANT,
        content: "Customers can request a refund within 30 days.",
        answerSnapshot: answerResult().data,
        createdAt: now,
      },
    ],
    ...overrides,
  };
}

function req<TSchema>(
  body: Record<string, unknown> = {},
  params: Record<string, string> = {},
): ApiRequest<TSchema & never> {
  return {
    params,
    query: {},
    body,
    userId: "usr_1",
    workspaceId: "wsp_1",
    requestId: "req_1",
    raw: {} as ApiRequest["raw"],
  } as ApiRequest<TSchema & never>;
}

describe("chats controller", () => {
  beforeEach(() => {
    routeAndAnswer.mockReset();
    routeAndAnswer.mockResolvedValue(answerResult());
  });

  it("creates a chat on first submitted question and persists user plus assistant messages", async () => {
    const create = vi.fn(async () => chatRow());
    const prisma = { chat: { create } } as unknown as PrismaClient;
    const controller = createChatsController(prisma);

    const result = await controller.create(req({ question: "  What is our refund policy?  " }));

    expect(result.ok).toBe(true);
    expect(routeAndAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ actor: { userId: "usr_1", workspaceId: "wsp_1" } }),
      "What is our refund policy?",
    );
    const args = create.mock.calls[0][0];
    expect(args.data.workspaceId).toBe("wsp_1");
    expect(args.data.title).toBe("What is our refund policy?");
    expect(args.data.messages.create).toMatchObject([
      { role: ChatMessageRole.USER, content: "What is our refund policy?" },
      {
        role: ChatMessageRole.ASSISTANT,
        content: "Customers can request a refund within 30 days.",
        answerSnapshot: expect.objectContaining({ answer: "Customers can request a refund within 30 days." }),
      },
    ]);
  });

  it("appends follow-up questions to the active chat", async () => {
    const findFirst = vi.fn().mockResolvedValueOnce({ id: "chat_1" }).mockResolvedValueOnce(chatRow());
    const update = vi.fn(async () => ({}));
    const prisma = { chat: { findFirst, update } } as unknown as PrismaClient;
    const controller = createChatsController(prisma);

    const result = await controller.append(req({ question: "Any exclusions?" }, { id: "chat_1" }));

    expect(result.ok).toBe(true);
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: "chat_1", workspaceId: "wsp_1", deletedAt: null },
      select: { id: true },
    });
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id_workspaceId: { id: "chat_1", workspaceId: "wsp_1" } },
        data: {
          messages: {
            create: expect.arrayContaining([
              expect.objectContaining({ role: ChatMessageRole.USER, content: "Any exclusions?" }),
              expect.objectContaining({ role: ChatMessageRole.ASSISTANT }),
            ]),
          },
        },
      }),
    );
  });

  it("lists only active chats, fetching one assistant message per chat for the preview", async () => {
    // The query filters to the latest ASSISTANT message (take: 1), so the mock
    // returns a chat shaped like that result: a single assistant message.
    const assistantOnly = chatRow({
      messages: [
        {
          id: "msg_assistant",
          workspaceId: "wsp_1",
          chatId: "chat_1",
          role: ChatMessageRole.ASSISTANT,
          content: "Customers can request a refund within 30 days.",
          answerSnapshot: answerResult().data,
          createdAt: now,
        },
      ],
    });
    const findMany = vi.fn(async () => [assistantOnly]);
    const prisma = { chat: { findMany } } as unknown as PrismaClient;
    const controller = createChatsController(prisma);

    const result = await controller.list(req());

    expect(result.ok).toBe(true);
    expect(findMany).toHaveBeenCalledWith({
      where: { workspaceId: "wsp_1", deletedAt: null },
      include: {
        messages: {
          where: { role: ChatMessageRole.ASSISTANT },
          orderBy: { createdAt: "desc" },
          take: 1,
        },
      },
      orderBy: { updatedAt: "desc" },
    });
    if (result.ok) {
      expect(result.data.chats[0]?.preview).toBe("Customers can request a refund within 30 days.");
    }
  });

  it("rejects a whitespace-only question without running an answer pass", async () => {
    const create = vi.fn(async () => chatRow());
    const prisma = { chat: { create } } as unknown as PrismaClient;
    const controller = createChatsController(prisma);

    const result = await controller.create(req({ question: "   " }));

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.statusHint).toBe(400);
    expect(routeAndAnswer).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects an over-long question", async () => {
    const create = vi.fn(async () => chatRow());
    const prisma = { chat: { create } } as unknown as PrismaClient;
    const controller = createChatsController(prisma);

    const result = await controller.create(req({ question: "x".repeat(4001) }));

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.statusHint).toBe(400);
    expect(routeAndAnswer).not.toHaveBeenCalled();
  });

  it("soft deletes chats in the request workspace", async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const prisma = { chat: { updateMany } } as unknown as PrismaClient;
    const controller = createChatsController(prisma);

    const result = await controller.delete(req({}, { id: "chat_1" }));

    expect(result.ok).toBe(true);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "chat_1", workspaceId: "wsp_1", deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    });
  });
});
