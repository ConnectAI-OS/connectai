// BrainPage decline-copy wiring test: the Query panel must render the honest
// declineText output (the same helper AnswerView uses), so a no-grounding decline
// never falsely says "nothing connected" when a source is connected. No em dashes.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, fireEvent, act, within } from "@testing-library/react";

import BrainPage from "@/features/brain/BrainPage";
import type { ChatDetail, ChatSummary, QueryAnswer } from "@/services/generated/api-types";
import { renderWithProviders } from "@/test/render";

const { listChatsMock, createChatMock, getChatMock, createChatMessageMock, deleteChatMock } = vi.hoisted(() => ({
  listChatsMock: vi.fn(),
  createChatMock: vi.fn(),
  getChatMock: vi.fn(),
  createChatMessageMock: vi.fn(),
  deleteChatMock: vi.fn(),
}));

vi.mock("@/services/generated/api-client", () => ({
  listChats: listChatsMock,
  createChat: createChatMock,
  getChat: getChatMock,
  createChatMessage: createChatMessageMock,
  deleteChat: deleteChatMock,
}));

function declinedAnswer(connected: boolean): QueryAnswer {
  return {
    answer: "I don't have anything connected about that yet.",
    citations: [],
    freshness: {
      label: "as of last sync (pending)",
      pending: true,
      asOfClock: "2026-06-04T00:00:00.000Z",
      perSource: connected
        ? [{ provider: "GMAIL", status: "READY", lastSyncedAt: null, actionRequired: false, stale: false }]
        : [],
    },
    coverage: { earliestCovered: null, backfilling: false },
    declined: true,
    reason: "no-grounding",
  };
}

function groundedAnswer(answer: string): QueryAnswer {
  return {
    answer,
    citations: [{ statement: "Pipeline changed after two new replies." }],
    freshness: {
      label: "as of Jun 6, 2026",
      pending: false,
      asOfClock: "2026-06-06T00:00:00.000Z",
      perSource: [{ provider: "GMAIL", status: "READY", lastSyncedAt: "2026-06-06T00:00:00.000Z", actionRequired: false, stale: false }],
    },
    coverage: { earliestCovered: "2026-05-01T00:00:00.000Z", backfilling: false },
    declined: false,
  };
}

function chatSummary(overrides: Partial<ChatSummary> = {}): ChatSummary {
  return {
    id: "chat-refund",
    title: "Refund policy",
    preview: "Customers can request a refund within 30 days.",
    createdAt: "2026-06-05T18:30:00.000Z",
    updatedAt: "2026-06-05T18:30:00.000Z",
    ...overrides,
  };
}

function chatDetail(question: string, answer: QueryAnswer, overrides: Partial<ChatDetail> = {}): ChatDetail {
  const id = overrides.id ?? "chat-new";
  return {
    id,
    title: question.length > 42 ? `${question.slice(0, 39)}...` : question,
    preview: answer.answer,
    createdAt: "2026-06-06T00:00:00.000Z",
    updatedAt: "2026-06-06T00:00:00.000Z",
    messages: [
      { id: `${id}-user`, role: "USER", content: question, answerSnapshot: null, createdAt: "2026-06-06T00:00:00.000Z" },
      { id: `${id}-assistant`, role: "ASSISTANT", content: answer.answer, answerSnapshot: answer, createdAt: "2026-06-06T00:00:01.000Z" },
    ],
    ...overrides,
  };
}

async function askOnBrain(): Promise<void> {
  await act(async () => {
    renderWithProviders(<BrainPage />);
  });
  fireEvent.change(screen.getByTestId("brain-ask-input"), { target: { value: "how many emails this year" } });
  await act(async () => {
    fireEvent.click(screen.getByTestId("brain-ask-submit"));
  });
}

describe("BrainPage decline copy", () => {
  beforeEach(() => {
    listChatsMock.mockReset();
    createChatMock.mockReset();
    getChatMock.mockReset();
    createChatMessageMock.mockReset();
    deleteChatMock.mockReset();
    listChatsMock.mockResolvedValue({ chats: [] });
    deleteChatMock.mockResolvedValue({ id: "chat-refund", deletedAt: "2026-06-06T00:00:00.000Z" });
  });

  it("keeps past chats hidden until the rail button is clicked", async () => {
    listChatsMock.mockResolvedValueOnce({ chats: [chatSummary()] });
    await act(async () => {
      renderWithProviders(<BrainPage />);
    });
    expect(screen.getByTestId("past-chat-rail")).toHaveAttribute("aria-hidden", "true");
    fireEvent.click(screen.getByTestId("past-chat-rail-toggle"));
    expect(screen.getByTestId("past-chat-rail")).toHaveAttribute("aria-hidden", "false");
  });

  it("hides the chats button when there are no previous chats", async () => {
    await act(async () => {
      renderWithProviders(<BrainPage />);
    });
    expect(screen.queryByTestId("past-chat-rail-toggle")).not.toBeInTheDocument();
    expect(screen.queryByTestId("past-chat-rail")).not.toBeInTheDocument();
  });

  it("opens on a branded new chat state", async () => {
    await act(async () => {
      renderWithProviders(<BrainPage />);
    });
    expect(screen.getByTestId("query-empty-brand")).toHaveTextContent("ConnectAI");
    expect(screen.queryByTestId("turn-question-0")).not.toBeInTheDocument();
  });

  it("displays the selected saved chat from the past chat rail", async () => {
    let container!: HTMLElement;
    listChatsMock.mockResolvedValueOnce({ chats: [chatSummary()] });
    getChatMock.mockResolvedValueOnce(chatDetail("What is our refund policy?", groundedAnswer("Customers can request a refund within 30 days."), { id: "chat-refund", title: "Refund policy" }));
    await act(async () => {
      container = renderWithProviders(<BrainPage />).container;
    });
    fireEvent.click(screen.getByTestId("past-chat-rail-toggle"));
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("past-chat-rail")).getByRole("button", { name: /open refund policy/i }));
    });
    expect(screen.getByTestId("turn-question-0")).toHaveTextContent(/what is our refund policy/i);
    expect(screen.getByTestId("answer-grounded")).toHaveTextContent(/30 days/i);
    expect(screen.getByTestId("past-chat-rail")).toHaveAttribute("aria-hidden", "true");
    const thread = container.querySelector(".query-thread");
    const composer = container.querySelector(".query-composer");
    expect(thread?.compareDocumentPosition(composer!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("stores a newly answered query as the active conversation", async () => {
    createChatMock.mockResolvedValueOnce(chatDetail("how many emails this year", groundedAnswer("Two investor follow-ups landed this morning.")));
    await askOnBrain();
    expect(screen.getByTestId("turn-question-0")).toHaveTextContent("how many emails this year");
    expect(screen.getByTestId("answer-grounded")).toHaveTextContent("Two investor follow-ups landed this morning.");

    fireEvent.click(screen.getByTestId("past-chat-rail-toggle"));
    expect(screen.getByRole("button", { name: /open how many emails this year/i })).toBeInTheDocument();
  });

  it("starts a new chat from the chats rail action", async () => {
    listChatsMock.mockResolvedValueOnce({ chats: [chatSummary()] });
    getChatMock.mockResolvedValueOnce(chatDetail("What is our refund policy?", groundedAnswer("Customers can request a refund within 30 days."), { id: "chat-refund", title: "Refund policy" }));
    await act(async () => {
      renderWithProviders(<BrainPage />);
    });
    fireEvent.click(screen.getByTestId("past-chat-rail-toggle"));
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("past-chat-rail")).getByRole("button", { name: /open refund policy/i }));
    });
    expect(screen.getByTestId("turn-question-0")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("past-chat-rail-toggle"));
    fireEvent.click(within(screen.getByTestId("past-chat-rail")).getByTestId("new-chat-button"));
    expect(screen.queryByTestId("turn-question-0")).not.toBeInTheDocument();
    expect(screen.getByTestId("query-empty-brand")).toHaveTextContent("ConnectAI");
  });

  it("deletes the active chat and returns to new chat state", async () => {
    listChatsMock.mockResolvedValueOnce({ chats: [chatSummary()] });
    getChatMock.mockResolvedValueOnce(chatDetail("What is our refund policy?", groundedAnswer("Customers can request a refund within 30 days."), { id: "chat-refund", title: "Refund policy" }));
    await act(async () => {
      renderWithProviders(<BrainPage />);
    });
    fireEvent.click(screen.getByTestId("past-chat-rail-toggle"));
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("past-chat-rail")).getByRole("button", { name: /open refund policy/i }));
    });
    expect(screen.getByTestId("turn-question-0")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("past-chat-rail-toggle"));
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("past-chat-rail")).getByRole("button", { name: /delete refund policy/i }));
    });

    expect(deleteChatMock).toHaveBeenCalledWith({ id: "chat-refund" });
    expect(screen.queryByTestId("turn-question-0")).not.toBeInTheDocument();
    expect(screen.getByTestId("query-empty-brand")).toHaveTextContent("ConnectAI");
  });

  it("no-grounding does NOT say 'nothing connected' when a source is connected", async () => {
    createChatMock.mockResolvedValueOnce(chatDetail("how many emails this year", declinedAnswer(true)));
    await askOnBrain();
    const el = await screen.findByTestId("decline-no-grounding");
    expect(el).toHaveTextContent(/connected data/i);
    expect(el).not.toHaveTextContent(/nothing is connected/i);
    expect(el).not.toHaveTextContent(/anything connected/i);
  });

  it("no-grounding prompts to connect when NO source is connected", async () => {
    createChatMock.mockResolvedValueOnce(chatDetail("how many emails this year", declinedAnswer(false)));
    await askOnBrain();
    const el = await screen.findByTestId("decline-no-grounding");
    expect(el).toHaveTextContent(/connect a source/i);
  });
});
