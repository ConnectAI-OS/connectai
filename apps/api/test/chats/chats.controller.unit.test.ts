import { describe, expect, it, beforeEach, vi } from "vitest";
import type { PrismaClient } from "@connectai/database";
import { ChatMessageRole } from "@connectai/database";
import type { ApiRequest } from "../../src/transport/types.js";

const routeAndAnswer = vi.fn();

vi.mock("../../src/application/services/query/router.js", () => ({
  routeAndAnswer,
  // Matches the real guard (a non-decline carrying clarifying:true), so toSnapshot persists clarify turns.
  isClarify: (r: { declined: boolean; clarifying?: boolean }) => !r.declined && r.clarifying === true,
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
        turnId: "turn_1",
        workspaceId: "wsp_1",
        chatId: "chat_1",
        role: ChatMessageRole.USER,
        content: "What is our refund policy?",
        answerSnapshot: null,
        createdAt: now,
      },
      {
        id: "msg_assistant",
        turnId: "turn_1",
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

  it("creates a chat before answering the first submitted question", async () => {
    const create = vi.fn(async () => chatRow());
    const update = vi.fn(async () => ({}));
    const findFirst = vi.fn(async () => chatRow());
    const prisma = { chat: { create, update, findFirst } } as unknown as PrismaClient;
    const controller = createChatsController(prisma);

    const result = await controller.create(req({ question: "  What is our refund policy?  " }));

    expect(result.ok).toBe(true);
    expect(create.mock.invocationCallOrder[0]).toBeLessThan(routeAndAnswer.mock.invocationCallOrder[0]);
    expect(routeAndAnswer.mock.invocationCallOrder[0]).toBeLessThan(update.mock.invocationCallOrder[0]);
    expect(routeAndAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ actor: { userId: "usr_1", workspaceId: "wsp_1" } }),
      "What is our refund policy?",
    );
    const args = create.mock.calls[0][0];
    expect(args.data.workspaceId).toBe("wsp_1");
    expect(args.data.title).toBe("What is our refund policy?");
    expect(args.data.messages.create).toMatchObject([
      { role: ChatMessageRole.USER, content: "What is our refund policy?" },
    ]);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id_workspaceId: { id: "chat_1", workspaceId: "wsp_1" } },
        data: {
          messages: {
            create: expect.objectContaining({
              role: ChatMessageRole.ASSISTANT,
              content: "Customers can request a refund within 30 days.",
              answerSnapshot: expect.objectContaining({ answer: "Customers can request a refund within 30 days." }),
            }),
          },
        },
      }),
    );
  });

  it("appends follow-up questions to the active chat, threading the prior turns (S3)", async () => {
    // S3: the existence query now loads the chat WITH messages so the prior turns can be threaded.
    const findFirst = vi.fn().mockResolvedValueOnce(chatRow()).mockResolvedValueOnce(chatRow());
    const update = vi.fn(async () => ({}));
    const count = vi.fn(async () => 1);
    const prisma = { chat: { findFirst, update }, chatMessage: { count } } as unknown as PrismaClient;
    const controller = createChatsController(prisma);

    const result = await controller.append(req({ question: "Any exclusions?" }, { id: "chat_1" }));

    expect(result.ok).toBe(true);
    // The existence query is now the message-loading shape (loadChat), not select-id.
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: "chat_1", workspaceId: "wsp_1", deletedAt: null },
      include: { messages: { orderBy: [{ turnOrdinal: "asc" }, { createdAt: "asc" }, { id: "asc" }] } },
    });
    // The prior turn (the seeded refund Q+A) is passed to the router as server-populated priorTurns,
    // and priorTurnWasClarify is false because that prior turn was a normal answer (S4).
    expect(routeAndAnswer).toHaveBeenCalledWith(
      expect.anything(),
      "Any exclusions?",
      {
        priorTurns: [
          { question: "What is our refund policy?", answer: "Customers can request a refund within 30 days." },
        ],
        priorTurnWasClarify: false,
      },
    );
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
    expect(count).toHaveBeenCalledWith({
      where: { chatId: "chat_1", workspaceId: "wsp_1", role: ChatMessageRole.USER },
    });
  });

  it("S4: a clarify result persists clarifying + the option chips in the assistant snapshot", async () => {
    const findFirst = vi.fn().mockResolvedValueOnce(chatRow({ messages: [] })).mockResolvedValueOnce(chatRow());
    const update = vi.fn(async () => ({}));
    const count = vi.fn(async () => 0);
    const prisma = { chat: { findFirst, update }, chatMessage: { count } } as unknown as PrismaClient;
    const controller = createChatsController(prisma);
    routeAndAnswer.mockResolvedValueOnce({
      ok: true,
      data: {
        answer: "Which account do you mean?",
        citations: [],
        freshness: answerResult().data.freshness,
        coverage: answerResult().data.coverage,
        declined: false,
        clarifying: true,
        options: [{ label: "Acme", ref: "acme" }, { label: "Beta", ref: "beta" }],
      },
    });

    const result = await controller.append(req({ question: "who owns it?" }, { id: "chat_1" }));
    expect(result.ok).toBe(true);
    const created = update.mock.calls[0]![0].data.messages.create as Array<Record<string, unknown>>;
    const assistant = created.find((m) => m["role"] === ChatMessageRole.ASSISTANT)!;
    expect(assistant["content"]).toBe("Which account do you mean?");
    expect(assistant["answerSnapshot"]).toMatchObject({ clarifying: true, options: [{ label: "Acme", ref: "acme" }, { label: "Beta", ref: "beta" }] });
  });

  it("S4: a resume after a clarify sets priorTurnWasClarify=true from the prior snapshot", async () => {
    const clarifyTurn = chatRow({
      messages: [
        { id: "u", turnId: "t1", turnOrdinal: 0, workspaceId: "wsp_1", chatId: "chat_1", role: ChatMessageRole.USER, content: "who owns it?", answerSnapshot: null, createdAt: now },
        { id: "a", turnId: "t1", turnOrdinal: 0, workspaceId: "wsp_1", chatId: "chat_1", role: ChatMessageRole.ASSISTANT, content: "Which account?", answerSnapshot: { answer: "Which account?", citations: [], freshness: answerResult().data.freshness, coverage: answerResult().data.coverage, declined: false, clarifying: true, options: [{ label: "Acme", ref: "acme" }] }, createdAt: now },
      ],
    });
    const findFirst = vi.fn().mockResolvedValueOnce(clarifyTurn).mockResolvedValueOnce(chatRow());
    const update = vi.fn(async () => ({}));
    const count = vi.fn(async () => 1);
    const prisma = { chat: { findFirst, update }, chatMessage: { count } } as unknown as PrismaClient;
    const controller = createChatsController(prisma);

    await controller.append(req({ question: "the Acme one" }, { id: "chat_1" }));
    expect(routeAndAnswer).toHaveBeenCalledWith(
      expect.anything(),
      "the Acme one",
      expect.objectContaining({ priorTurnWasClarify: true }),
    );
  });

  it("first append on an empty chat threads NO prior turns (no crash on zero messages)", async () => {
    // A brand-new chat: existence loads a chat with an empty messages array; priorTurns must be [].
    const emptyChat = chatRow({ messages: [] });
    const findFirst = vi.fn().mockResolvedValueOnce(emptyChat).mockResolvedValueOnce(chatRow());
    const update = vi.fn(async () => ({}));
    const count = vi.fn(async () => 0);
    const prisma = { chat: { findFirst, update }, chatMessage: { count } } as unknown as PrismaClient;
    const controller = createChatsController(prisma);

    const result = await controller.append(req({ question: "First question?" }, { id: "chat_1" }));

    expect(result.ok).toBe(true);
    expect(routeAndAnswer).toHaveBeenCalledWith(expect.anything(), "First question?", { priorTurns: [], priorTurnWasClarify: false });
  });

  it("retries append persistence when a concurrent request wins the same turn ordinal", async () => {
    const findFirst = vi.fn().mockResolvedValueOnce(chatRow()).mockResolvedValueOnce(chatRow());
    const update = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }))
      .mockResolvedValueOnce({});
    const count = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(2);
    const prisma = { chat: { findFirst, update }, chatMessage: { count } } as unknown as PrismaClient;
    const controller = createChatsController(prisma);

    const result = await controller.append(req({ question: "Any exclusions?" }, { id: "chat_1" }));

    expect(result.ok).toBe(true);
    expect(count).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[0][0].data.messages.create).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: ChatMessageRole.USER, turnOrdinal: 1 }),
        expect.objectContaining({ role: ChatMessageRole.ASSISTANT, turnOrdinal: 1 }),
      ]),
    );
    expect(update.mock.calls[1][0].data.messages.create).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: ChatMessageRole.USER, turnOrdinal: 2 }),
        expect.objectContaining({ role: ChatMessageRole.ASSISTANT, turnOrdinal: 2 }),
      ]),
    );
  });

  it("returns explicit turns paired by turn id even when message timestamps are tied", async () => {
    const sameTime = new Date("2026-06-06T12:00:00.000Z");
    const findFirst = vi.fn().mockResolvedValueOnce(
      chatRow({
        messages: [
          {
            id: "msg_a2",
            turnId: "turn_2",
            workspaceId: "wsp_1",
            chatId: "chat_1",
            role: ChatMessageRole.ASSISTANT,
            content: "Board prep has three open asks.",
            answerSnapshot: answerResult("Board prep has three open asks.").data,
            createdAt: sameTime,
          },
          {
            id: "msg_u1",
            turnId: "turn_1",
            workspaceId: "wsp_1",
            chatId: "chat_1",
            role: ChatMessageRole.USER,
            content: "What changed this week?",
            answerSnapshot: null,
            createdAt: sameTime,
          },
          {
            id: "msg_u2",
            turnId: "turn_2",
            workspaceId: "wsp_1",
            chatId: "chat_1",
            role: ChatMessageRole.USER,
            content: "What do we know about the board prep?",
            answerSnapshot: null,
            createdAt: sameTime,
          },
          {
            id: "msg_a1",
            turnId: "turn_1",
            workspaceId: "wsp_1",
            chatId: "chat_1",
            role: ChatMessageRole.ASSISTANT,
            content: "Pipeline changed after two new replies.",
            answerSnapshot: answerResult("Pipeline changed after two new replies.").data,
            createdAt: sameTime,
          },
        ],
      }),
    );
    const prisma = { chat: { findFirst } } as unknown as PrismaClient;
    const controller = createChatsController(prisma);

    const result = await controller.get(req({}, { id: "chat_1" }));

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.turns).toEqual([
        expect.objectContaining({
          id: "turn_1",
          question: "What changed this week?",
          answer: expect.objectContaining({ answer: "Pipeline changed after two new replies." }),
        }),
        expect.objectContaining({
          id: "turn_2",
          question: "What do we know about the board prep?",
          answer: expect.objectContaining({ answer: "Board prep has three open asks." }),
        }),
      ]);
    }
  });

  it("keeps legacy message-paired turns when a migrated chat also has explicit turns", async () => {
    const findFirst = vi.fn().mockResolvedValueOnce(
      chatRow({
        messages: [
          {
            id: "msg_legacy_user",
            turnId: null,
            turnOrdinal: null,
            workspaceId: "wsp_1",
            chatId: "chat_1",
            role: ChatMessageRole.USER,
            content: "Legacy question?",
            answerSnapshot: null,
            createdAt: new Date("2026-06-06T12:00:00.000Z"),
          },
          {
            id: "msg_legacy_assistant",
            turnId: null,
            turnOrdinal: null,
            workspaceId: "wsp_1",
            chatId: "chat_1",
            role: ChatMessageRole.ASSISTANT,
            content: "Legacy answer.",
            answerSnapshot: answerResult("Legacy answer.").data,
            createdAt: new Date("2026-06-06T12:00:01.000Z"),
          },
          {
            id: "msg_new_user",
            turnId: "turn_new",
            turnOrdinal: 1,
            workspaceId: "wsp_1",
            chatId: "chat_1",
            role: ChatMessageRole.USER,
            content: "New question?",
            answerSnapshot: null,
            createdAt: new Date("2026-06-06T12:00:02.000Z"),
          },
          {
            id: "msg_new_assistant",
            turnId: "turn_new",
            turnOrdinal: 1,
            workspaceId: "wsp_1",
            chatId: "chat_1",
            role: ChatMessageRole.ASSISTANT,
            content: "New answer.",
            answerSnapshot: answerResult("New answer.").data,
            createdAt: new Date("2026-06-06T12:00:03.000Z"),
          },
        ],
      }),
    );
    const prisma = { chat: { findFirst } } as unknown as PrismaClient;
    const controller = createChatsController(prisma);

    const result = await controller.get(req({}, { id: "chat_1" }));

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.turns.map((turn) => turn.question)).toEqual(["Legacy question?", "New question?"]);
      expect(result.data.turns.map((turn) => turn.answer.answer)).toEqual(["Legacy answer.", "New answer."]);
    }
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

  it("persists a capability-gap decline reason in the answer snapshot", async () => {
    // Persistence-wiring check: the write path copies a "capability-gap" decline reason into
    // the stored answerSnapshot. The wire-contract / read-path enum lock (the load-bearing
    // runtime surface) lives in test/openapi/decline-reason-contract; the snapshot TYPE
    // derives reason from RoutedDecline so it cannot drift at compile time.
    const create = vi.fn(async () => chatRow());
    const update = vi.fn(async () => ({}));
    const findFirst = vi.fn(async () => chatRow());
    const prisma = { chat: { create, update, findFirst } } as unknown as PrismaClient;
    const controller = createChatsController(prisma);
    routeAndAnswer.mockResolvedValue({
      ok: true,
      data: {
        answer: "No sources are connected to this workspace yet.",
        citations: [],
        freshness: { label: "as of Jun 6, 2026", pending: false, asOfClock: now, perSource: [] },
        coverage: { earliestCovered: null, backfilling: false },
        declined: true,
        reason: "capability-gap",
      },
    });

    const result = await controller.create(req({ question: "what's on my calendar?" }));

    expect(result.ok).toBe(true);
    const updateArg = update.mock.calls[0][0] as {
      data: { messages: { create: { answerSnapshot: { reason?: string; declined?: boolean } } } };
    };
    expect(updateArg.data.messages.create.answerSnapshot).toMatchObject({
      declined: true,
      reason: "capability-gap",
    });
  });

  it("S3/S4: the persisted answerSnapshot RETAINS caveat + drillDown (so /brain renders them on reload)", async () => {
    routeAndAnswer.mockResolvedValue({
      ok: true,
      data: {
        ...answerResult().data,
        caveat: "Heads up: this is a best-effort answer.",
        drillDown: [{ provider: "GMAIL", displayName: "Gmail" }, { provider: "SLACK", displayName: "Slack" }],
      },
    });
    const create = vi.fn(async () => chatRow());
    const update = vi.fn(async () => ({}));
    const findFirst = vi.fn(async () => chatRow());
    const prisma = { chat: { create, update, findFirst } } as unknown as PrismaClient;
    const controller = createChatsController(prisma);

    await controller.create(req({ question: "what happened in the outage" }));

    const snapshot = update.mock.calls[0][0].data.messages.create.answerSnapshot;
    expect(snapshot.caveat).toBe("Heads up: this is a best-effort answer.");
    expect(snapshot.drillDown).toEqual([
      { provider: "GMAIL", displayName: "Gmail" },
      { provider: "SLACK", displayName: "Slack" },
    ]);
  });

  it("S4: a sourceTypes body scope threads to routeAndAnswer as pinnedSourceTypes (deepen one provider)", async () => {
    const create = vi.fn(async () => chatRow());
    const update = vi.fn(async () => ({}));
    const findFirst = vi.fn(async () => chatRow());
    const prisma = { chat: { create, update, findFirst } } as unknown as PrismaClient;
    const controller = createChatsController(prisma);

    await controller.create(req({ question: "deepen this", sourceTypes: ["SLACK"] }));

    expect(routeAndAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ actor: { userId: "usr_1", workspaceId: "wsp_1" } }),
      "deepen this",
      expect.objectContaining({ pinnedSourceTypes: ["SLACK"] }),
    );
  });

  it("S4: append() also threads a sourceTypes scope as pinnedSourceTypes (alongside priorTurns)", async () => {
    const findFirst = vi.fn().mockResolvedValueOnce(chatRow()).mockResolvedValueOnce(chatRow());
    const update = vi.fn(async () => ({}));
    const count = vi.fn(async () => 1);
    const prisma = { chat: { findFirst, update }, chatMessage: { count } } as unknown as PrismaClient;
    const controller = createChatsController(prisma);

    await controller.append(req({ question: "deepen this", sourceTypes: ["GMAIL"] }, { id: "chat_1" }));

    expect(routeAndAnswer).toHaveBeenCalledWith(
      expect.anything(),
      "deepen this",
      expect.objectContaining({ pinnedSourceTypes: ["GMAIL"] }),
    );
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
