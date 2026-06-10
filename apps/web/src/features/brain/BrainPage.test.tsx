// BrainPage decline-copy wiring test: the Query panel must render the honest
// declineText output (the same helper AnswerView uses), so a no-grounding decline
// never falsely says "nothing connected" when a source is connected. No em dashes.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { screen, fireEvent, act, within, cleanup } from "@testing-library/react";

import BrainPage from "@/features/brain/BrainPage";
import type { ChatDetail, ChatSummary, QueryAnswer } from "@/services/generated/api-types";
import { renderWithProviders } from "@/test/render";

const { listChatsMock, createChatMock, getChatMock, createChatMessageMock, deleteChatMock, gsapFromToMock } = vi.hoisted(() => ({
  listChatsMock: vi.fn(),
  createChatMock: vi.fn(),
  getChatMock: vi.fn(),
  createChatMessageMock: vi.fn(),
  deleteChatMock: vi.fn(),
  gsapFromToMock: vi.fn(),
}));

vi.mock("@/services/generated/api-client", () => ({
  listChats: listChatsMock,
  createChat: createChatMock,
  getChat: getChatMock,
  createChatMessage: createChatMessageMock,
  deleteChat: deleteChatMock,
}));

vi.mock("gsap", () => ({
  default: {
    context: (fn: () => void) => {
      fn();
      return { revert: vi.fn() };
    },
    fromTo: gsapFromToMock,
  },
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
      { id: `${id}-user`, turnId: `${id}-turn`, turnOrdinal: 0, role: "USER", content: question, answerSnapshot: null, createdAt: "2026-06-06T00:00:00.000Z" },
      { id: `${id}-assistant`, turnId: `${id}-turn`, turnOrdinal: 0, role: "ASSISTANT", content: answer.answer, answerSnapshot: answer, createdAt: "2026-06-06T00:00:01.000Z" },
    ],
    turns: [
      {
        id: `${id}-turn`,
        ordinal: 0,
        question,
        answer,
        userMessageId: `${id}-user`,
        assistantMessageId: `${id}-assistant`,
        createdAt: "2026-06-06T00:00:00.000Z",
        answeredAt: "2026-06-06T00:00:01.000Z",
      },
    ],
    ...overrides,
  };
}

function threadAnimationCount(): number {
  return gsapFromToMock.mock.calls.filter((call) => {
    const fromVars = call[1] as { filter?: string; opacity?: number; y?: number } | undefined;
    return fromVars?.opacity === 0 && fromVars.y === 10 && fromVars.filter === "blur(2px)";
  }).length;
}

function appKitCss(): string {
  return readFileSync("src/styles/app-kit.css", "utf8");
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
    gsapFromToMock.mockClear();
    window.localStorage.clear();
    listChatsMock.mockResolvedValue({ chats: [] });
    deleteChatMock.mockResolvedValue({ id: "chat-refund", deletedAt: "2026-06-06T00:00:00.000Z" });
  });

  it("keeps past chats hidden until the rail button is clicked", async () => {
    listChatsMock.mockResolvedValueOnce({ chats: [chatSummary()] });
    await act(async () => {
      renderWithProviders(<BrainPage />);
    });
    expect(screen.getByTestId("past-chat-rail-toggle")).toHaveTextContent("History");
    expect(screen.getByTestId("past-chat-rail")).toHaveAttribute("aria-hidden", "true");
    fireEvent.click(screen.getByTestId("past-chat-rail-toggle"));
    expect(screen.getByTestId("past-chat-rail")).toHaveAttribute("aria-hidden", "false");
    expect(screen.getByText("Conversation history")).toBeInTheDocument();
    expect(screen.getByTestId("new-chat-button")).toHaveTextContent("New chat");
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
    expect(screen.getByTestId("answer-grounded")).toHaveClass("query-answer-text");
    expect(screen.getByTestId("answer-grounded")).not.toHaveClass("query-answer-card");
    expect(within(screen.getByTestId("answer-grounded")).queryByText("ConnectAI")).not.toBeInTheDocument();
    expect(container.querySelector(".query-assistant-avatar img")).toBeInTheDocument();
    expect(appKitCss()).toMatch(/\.query-assistant-turn\s*\{[^}]*grid-template-columns:\s*42px minmax\(0,\s*1fr\);/s);
    expect(appKitCss()).toMatch(/\.query-answer-text\s*\{[^}]*border-radius:\s*6px 20px 20px 20px;/s);
    expect(appKitCss()).not.toMatch(/\.query-answer-text::before,\s*\.query-answer-stream::before\s*\{/s);
    expect(screen.getByTestId("past-chat-rail")).toHaveAttribute("aria-hidden", "true");
    const thread = container.querySelector(".query-thread");
    const composer = container.querySelector(".query-composer");
    expect(thread?.compareDocumentPosition(composer!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("keeps the scrollable conversation clear of the fixed ask bar", () => {
    const css = appKitCss();

    expect(css).toMatch(/\.scroll\s*\{[^}]*min-height:\s*0;/s);
    expect(css).toMatch(/\.query-workbench\s*\{[^}]*height:\s*100%;/s);
    expect(css).toMatch(
      /\.query-workbench\.has-thread\s+\.query-thread\s*\{[^}]*padding-bottom:\s*calc\(var\(--query-composer-bottom\) \+ 100px\);/s,
    );
    expect(css).toMatch(/\.scroll,\s*\.query-thread,\s*\.past-chat-list\s*\{[^}]*scrollbar-color:/s);
    expect(css).toMatch(/\.scroll::-webkit-scrollbar-thumb,\s*\.query-thread::-webkit-scrollbar-thumb,\s*\.past-chat-list::-webkit-scrollbar-thumb\s*\{[^}]*border-radius:\s*var\(--radius-full\);/s);
  });

  it("stores a newly answered query as the active conversation", async () => {
    createChatMock.mockResolvedValueOnce(chatDetail("how many emails this year", groundedAnswer("Two investor follow-ups landed this morning.")));
    await askOnBrain();
    expect(screen.getByTestId("turn-question-0")).toHaveTextContent("how many emails this year");
    expect(screen.getByTestId("answer-grounded")).toHaveTextContent("Two investor follow-ups landed this morning.");
    expect(threadAnimationCount()).toBeGreaterThan(0);

    fireEvent.click(screen.getByTestId("past-chat-rail-toggle"));
    expect(screen.getByRole("button", { name: /open how many emails this year/i })).toBeInTheDocument();
  });

  it("renders connections setup URLs as a here link instead of raw localhost text", async () => {
    createChatMock.mockResolvedValueOnce(
      chatDetail(
        "hi",
        groundedAnswer("No sources are connected to this workspace yet. Connect one at http://localhost:5173/connections."),
      ),
    );
    await act(async () => {
      renderWithProviders(<BrainPage />);
    });
    fireEvent.change(screen.getByTestId("brain-ask-input"), { target: { value: "hi" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("brain-ask-submit"));
    });

    expect(screen.queryByText(/http:\/\/localhost:5173\/connections/i)).not.toBeInTheDocument();
    const link = screen.getByRole("link", { name: "here" });
    expect(link).toHaveAttribute("href", "/connections");
    expect(screen.getByTestId("answer-grounded")).toHaveTextContent(
      "No sources are connected to this workspace yet. Connect one here.",
    );
  });

  it("moves a submitted question into the thread while the answer is pending without using the global pending class", async () => {
    let resolveCreateChat!: (chat: ChatDetail) => void;
    let container!: HTMLElement;
    createChatMock.mockReturnValueOnce(
      new Promise<ChatDetail>((resolve) => {
        resolveCreateChat = resolve;
      }),
    );
    await act(async () => {
      container = renderWithProviders(<BrainPage />).container;
    });

    fireEvent.change(screen.getByTestId("brain-ask-input"), { target: { value: "how many emails this year" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("brain-ask-submit"));
    });

    expect(screen.getByTestId("brain-ask-input")).toHaveValue("");
    expect(screen.getByTestId("turn-question-0")).toHaveTextContent("how many emails this year");
    expect(screen.getByTestId("answer-pending")).toHaveTextContent("Searching the brain");
    expect(screen.getByTestId("answer-pending")).toHaveClass("query-answer-stream");
    expect(screen.getByTestId("answer-pending")).not.toHaveClass("query-answer-card");
    expect(within(screen.getByTestId("answer-pending")).queryByText("ConnectAI")).not.toBeInTheDocument();
    expect(screen.getByTestId("answer-pending")).toHaveTextContent("Searching the brain");
    expect(container.querySelector(".query-assistant-avatar img")).toBeInTheDocument();
    expect(appKitCss()).toMatch(/\.query-answer-stream\s*\{[^}]*border-radius:\s*6px 20px 20px 20px;/s);
    expect(appKitCss()).toMatch(/\.query-pending-text\s*\{[^}]*animation:\s*query-text-reveal/s);
    expect(container.querySelector(".query-turn.pending")).not.toBeInTheDocument();
    expect(container.querySelector(".query-turn.is-pending")).toBeInTheDocument();

    await act(async () => {
      resolveCreateChat(chatDetail("how many emails this year", groundedAnswer("Two investor follow-ups landed this morning.")));
    });

    expect(screen.queryByTestId("answer-pending")).not.toBeInTheDocument();
    expect(screen.getByTestId("answer-grounded")).toHaveTextContent("Two investor follow-ups landed this morning.");
  });

  it("reopens the active chat after navigating away and back", async () => {
    createChatMock.mockResolvedValueOnce(chatDetail("how many emails this year", groundedAnswer("Two investor follow-ups landed this morning."), { id: "chat-new" }));
    await askOnBrain();
    expect(screen.getByTestId("turn-question-0")).toHaveTextContent("how many emails this year");

    cleanup();
    listChatsMock.mockResolvedValueOnce({
      chats: [
        chatSummary({
          id: "chat-new",
          title: "how many emails this year",
          preview: "Two investor follow-ups landed this morning.",
        }),
      ],
    });
    getChatMock.mockResolvedValueOnce(chatDetail("how many emails this year", groundedAnswer("Two investor follow-ups landed this morning."), { id: "chat-new" }));

    await act(async () => {
      renderWithProviders(<BrainPage />);
    });

    expect(getChatMock).toHaveBeenCalledWith({ id: "chat-new" });
    expect(screen.getByTestId("turn-question-0")).toHaveTextContent("how many emails this year");
    expect(screen.getByTestId("answer-grounded")).toHaveTextContent("Two investor follow-ups landed this morning.");
  });

  it("keeps a pending first chat through navigation and restores the completed response", async () => {
    let resolveCreateChat!: (chat: ChatDetail) => void;
    createChatMock.mockReturnValueOnce(
      new Promise<ChatDetail>((resolve) => {
        resolveCreateChat = resolve;
      }),
    );
    await act(async () => {
      renderWithProviders(<BrainPage />);
    });

    fireEvent.change(screen.getByTestId("brain-ask-input"), { target: { value: "how many emails this year" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("brain-ask-submit"));
    });

    expect(screen.getByTestId("turn-question-0")).toHaveTextContent("how many emails this year");
    expect(screen.getByTestId("answer-pending")).toBeInTheDocument();

    cleanup();
    listChatsMock.mockResolvedValueOnce({ chats: [] });

    await act(async () => {
      renderWithProviders(<BrainPage />);
    });

    expect(screen.queryByTestId("query-empty-brand")).not.toBeInTheDocument();
    expect(screen.getByTestId("turn-question-0")).toHaveTextContent("how many emails this year");
    expect(screen.getByTestId("answer-pending")).toBeInTheDocument();

    const completedChat = chatDetail("how many emails this year", groundedAnswer("Two investor follow-ups landed this morning."), {
      id: "chat-new",
    });
    getChatMock.mockResolvedValueOnce(completedChat);
    await act(async () => {
      resolveCreateChat(completedChat);
    });

    expect(getChatMock).toHaveBeenCalledWith({ id: "chat-new" });
    expect(await screen.findByTestId("answer-grounded")).toHaveTextContent("Two investor follow-ups landed this morning.");
    expect(screen.queryByTestId("answer-pending")).not.toBeInTheDocument();
  });

  it("restores a completed first chat after returning with only a pending question stored", async () => {
    window.localStorage.setItem(
      "connectai-pending-chat",
      JSON.stringify({ question: "how many emails this year", createdAt: "2026-06-06T00:00:00.000Z" }),
    );
    listChatsMock.mockResolvedValueOnce({
      chats: [
        chatSummary({
          id: "chat-new",
          title: "how many emails this year",
          preview: "Two investor follow-ups landed this morning.",
        }),
      ],
    });
    getChatMock.mockResolvedValueOnce(
      chatDetail("how many emails this year", groundedAnswer("Two investor follow-ups landed this morning."), {
        id: "chat-new",
      }),
    );

    await act(async () => {
      renderWithProviders(<BrainPage />);
    });

    expect(getChatMock).toHaveBeenCalledWith({ id: "chat-new" });
    expect(screen.queryByTestId("query-empty-brand")).not.toBeInTheDocument();
    expect(screen.getByTestId("turn-question-0")).toHaveTextContent("how many emails this year");
    expect(screen.getByTestId("answer-grounded")).toHaveTextContent("Two investor follow-ups landed this morning.");
  });

  it("keeps the pre-ask empty state hidden while restoring an active chat", async () => {
    let resolveListChats!: (value: { chats: ChatSummary[] }) => void;
    window.localStorage.setItem("connectai-active-chat-id", "chat-new");
    listChatsMock.mockReturnValueOnce(
      new Promise<{ chats: ChatSummary[] }>((resolve) => {
        resolveListChats = resolve;
      }),
    );
    let container!: HTMLElement;

    await act(async () => {
      container = renderWithProviders(<BrainPage />).container;
    });

    expect(screen.queryByTestId("query-empty-brand")).not.toBeInTheDocument();
    expect(container.querySelector(".query-workbench")).toHaveClass("has-thread");

    getChatMock.mockResolvedValueOnce(chatDetail("how many emails this year", groundedAnswer("Two investor follow-ups landed this morning."), { id: "chat-new" }));
    await act(async () => {
      resolveListChats({
        chats: [
          chatSummary({
            id: "chat-new",
            title: "how many emails this year",
            preview: "Two investor follow-ups landed this morning.",
          }),
        ],
      });
    });

    expect(screen.getByTestId("turn-question-0")).toHaveTextContent("how many emails this year");
  });

  it("does not replay the whole thread animation for a pending follow-up response", async () => {
    createChatMock.mockResolvedValueOnce(chatDetail("how many emails this year", groundedAnswer("Two investor follow-ups landed this morning."), { id: "chat-new" }));
    await askOnBrain();
    const initialTransitionCount = threadAnimationCount();
    let resolveFollowUp!: (chat: ChatDetail) => void;
    createChatMessageMock.mockReturnValueOnce(
      new Promise<ChatDetail>((resolve) => {
        resolveFollowUp = resolve;
      }),
    );

    fireEvent.change(screen.getByTestId("brain-ask-input"), { target: { value: "what changed since then" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("brain-ask-submit"));
    });

    expect(screen.getByTestId("turn-question-1")).toHaveTextContent("what changed since then");
    expect(screen.getByTestId("answer-pending")).toBeInTheDocument();
    expect(threadAnimationCount()).toBe(initialTransitionCount);

    await act(async () => {
      resolveFollowUp(
        chatDetail("how many emails this year", groundedAnswer("Two investor follow-ups landed this morning."), {
          id: "chat-new",
          turns: [
            {
              id: "chat-new-turn-1",
              ordinal: 0,
              question: "how many emails this year",
              answer: groundedAnswer("Two investor follow-ups landed this morning."),
              userMessageId: "chat-new-user-1",
              assistantMessageId: "chat-new-assistant-1",
              createdAt: "2026-06-06T00:00:00.000Z",
              answeredAt: "2026-06-06T00:00:01.000Z",
            },
            {
              id: "chat-new-turn-2",
              ordinal: 1,
              question: "what changed since then",
              answer: groundedAnswer("One customer reply changed since then."),
              userMessageId: "chat-new-user-2",
              assistantMessageId: "chat-new-assistant-2",
              createdAt: "2026-06-06T00:00:02.000Z",
              answeredAt: "2026-06-06T00:00:03.000Z",
            },
          ],
        }),
      );
    });

    expect(screen.queryByTestId("answer-pending")).not.toBeInTheDocument();
    expect(screen.getByTestId("turn-question-1")).toHaveTextContent("what changed since then");
    expect(threadAnimationCount()).toBe(initialTransitionCount);
  });

  it("keeps the composer editable while a follow-up response is pending", async () => {
    createChatMock.mockResolvedValueOnce(chatDetail("how many emails this year", groundedAnswer("Two investor follow-ups landed this morning."), { id: "chat-new" }));
    await askOnBrain();
    let resolveFollowUp!: (chat: ChatDetail) => void;
    createChatMessageMock.mockReturnValueOnce(
      new Promise<ChatDetail>((resolve) => {
        resolveFollowUp = resolve;
      }),
    );

    fireEvent.change(screen.getByTestId("brain-ask-input"), { target: { value: "what changed since then" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("brain-ask-submit"));
    });

    expect(screen.getByTestId("brain-ask-input")).toHaveValue("");
    expect(screen.getByTestId("turn-question-1")).toHaveTextContent("what changed since then");
    expect(screen.getByTestId("answer-pending")).toBeInTheDocument();
    expect(screen.getByTestId("brain-ask-input")).toBeEnabled();

    fireEvent.change(screen.getByTestId("brain-ask-input"), { target: { value: "next draft" } });
    expect(screen.getByTestId("brain-ask-input")).toHaveValue("next draft");
    expect(screen.getByTestId("brain-ask-submit")).toBeDisabled();

    await act(async () => {
      resolveFollowUp(
        chatDetail("what changed since then", groundedAnswer("One customer reply changed since then."), {
          id: "chat-new",
          turns: [
            {
              id: "chat-new-turn-2",
              ordinal: 1,
              question: "what changed since then",
              answer: groundedAnswer("One customer reply changed since then."),
              userMessageId: "chat-new-user-2",
              assistantMessageId: "chat-new-assistant-2",
              createdAt: "2026-06-06T00:00:02.000Z",
              answeredAt: "2026-06-06T00:00:03.000Z",
            },
          ],
        }),
      );
    });

    expect(screen.getByTestId("brain-ask-input")).toHaveValue("next draft");
    expect(screen.getByTestId("brain-ask-submit")).toBeEnabled();
  });

  it("keeps a pending follow-up visible when active chat refresh returns stale turns", async () => {
    createChatMock.mockResolvedValueOnce(chatDetail("how many emails this year", groundedAnswer("Two investor follow-ups landed this morning."), { id: "chat-new" }));
    await askOnBrain();
    let resolveFollowUp!: (chat: ChatDetail) => void;
    createChatMessageMock.mockReturnValueOnce(
      new Promise<ChatDetail>((resolve) => {
        resolveFollowUp = resolve;
      }),
    );
    getChatMock.mockResolvedValueOnce(
      chatDetail("how many emails this year", groundedAnswer("Two investor follow-ups landed this morning."), {
        id: "chat-new",
        turns: [
          {
            id: "chat-new-turn-1",
            ordinal: 0,
            question: "how many emails this year",
            answer: groundedAnswer("Two investor follow-ups landed this morning."),
            userMessageId: "chat-new-user-1",
            assistantMessageId: "chat-new-assistant-1",
            createdAt: "2026-06-06T00:00:00.000Z",
            answeredAt: "2026-06-06T00:00:01.000Z",
          },
        ],
      }),
    );

    fireEvent.change(screen.getByTestId("brain-ask-input"), { target: { value: "what changed since then" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("brain-ask-submit"));
    });

    expect(screen.getByTestId("turn-question-1")).toHaveTextContent("what changed since then");
    expect(screen.getByTestId("answer-pending")).toBeInTheDocument();

    await act(async () => {});

    expect(screen.getByTestId("turn-question-1")).toHaveTextContent("what changed since then");
    expect(screen.getByTestId("answer-pending")).toBeInTheDocument();

    await act(async () => {
      resolveFollowUp(
        chatDetail("what changed since then", groundedAnswer("One customer reply changed since then."), {
          id: "chat-new",
          turns: [
            {
              id: "chat-new-turn-2",
              ordinal: 1,
              question: "what changed since then",
              answer: groundedAnswer("One customer reply changed since then."),
              userMessageId: "chat-new-user-2",
              assistantMessageId: "chat-new-assistant-2",
              createdAt: "2026-06-06T00:00:02.000Z",
              answeredAt: "2026-06-06T00:00:03.000Z",
            },
          ],
        }),
      );
    });

    expect(screen.queryByTestId("answer-pending")).not.toBeInTheDocument();
    expect(screen.getByTestId("turn-question-1")).toHaveTextContent("what changed since then");
  });

  it("keeps prior turns visible when a follow-up response only returns the new turn", async () => {
    createChatMock.mockResolvedValueOnce(chatDetail("how many emails this year", groundedAnswer("Two investor follow-ups landed this morning."), { id: "chat-new" }));
    await askOnBrain();
    createChatMessageMock.mockResolvedValueOnce(
      chatDetail("what changed since then", groundedAnswer("One customer reply changed since then."), {
        id: "chat-new",
        turns: [
          {
            id: "chat-new-turn-2",
            ordinal: 1,
            question: "what changed since then",
            answer: groundedAnswer("One customer reply changed since then."),
            userMessageId: "chat-new-user-2",
            assistantMessageId: "chat-new-assistant-2",
            createdAt: "2026-06-06T00:00:02.000Z",
            answeredAt: "2026-06-06T00:00:03.000Z",
          },
        ],
      }),
    );

    fireEvent.change(screen.getByTestId("brain-ask-input"), { target: { value: "what changed since then" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("brain-ask-submit"));
    });

    expect(screen.getByTestId("turn-question-0")).toHaveTextContent("how many emails this year");
    expect(screen.getByTestId("turn-question-1")).toHaveTextContent("what changed since then");
    expect(screen.getAllByTestId("answer-grounded")[0]).toHaveTextContent("Two investor follow-ups landed this morning.");
    expect(screen.getAllByTestId("answer-grounded")[1]).toHaveTextContent("One customer reply changed since then.");
  });

  it("replays the active chat transition when the already-active chat is clicked", async () => {
    listChatsMock.mockResolvedValueOnce({ chats: [chatSummary()] });
    getChatMock
      .mockResolvedValueOnce(chatDetail("What is our refund policy?", groundedAnswer("Customers can request a refund within 30 days."), { id: "chat-refund", title: "Refund policy" }))
      .mockResolvedValueOnce(chatDetail("What is our refund policy?", groundedAnswer("Customers can request a refund within 30 days."), { id: "chat-refund", title: "Refund policy" }));
    await act(async () => {
      renderWithProviders(<BrainPage />);
    });

    fireEvent.click(screen.getByTestId("past-chat-rail-toggle"));
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("past-chat-rail")).getByRole("button", { name: /open refund policy/i }));
    });
    const firstTransitionCount = threadAnimationCount();

    fireEvent.click(screen.getByTestId("past-chat-rail-toggle"));
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("past-chat-rail")).getByRole("button", { name: /open refund policy/i }));
    });

    expect(getChatMock).toHaveBeenCalledTimes(2);
    expect(threadAnimationCount()).toBeGreaterThan(firstTransitionCount);
    expect(screen.getByTestId("turn-question-0")).toHaveTextContent(/what is our refund policy/i);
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

  it("renders typed and suggested queries from explicit API turns without re-pairing messages", async () => {
    const first = "What do we know about AsterOps QA from connected tools?";
    const suggested = "What changed this week?";
    const third = "What do we know about the board prep?";
    const chat = chatDetail(first, groundedAnswer("AsterOps QA has a blocked release review."), {
      id: "chat-multi",
      messages: [
        { id: "msg-a2", turnId: "turn-2", turnOrdinal: 1, role: "ASSISTANT", content: "Two customer replies changed this week.", answerSnapshot: groundedAnswer("Two customer replies changed this week."), createdAt: "2026-06-06T00:00:00.000Z" },
        { id: "msg-u1", turnId: "turn-1", turnOrdinal: 0, role: "USER", content: first, answerSnapshot: null, createdAt: "2026-06-06T00:00:00.000Z" },
        { id: "msg-u2", turnId: "turn-2", turnOrdinal: 1, role: "USER", content: suggested, answerSnapshot: null, createdAt: "2026-06-06T00:00:00.000Z" },
        { id: "msg-a1", turnId: "turn-1", turnOrdinal: 0, role: "ASSISTANT", content: "AsterOps QA has a blocked release review.", answerSnapshot: groundedAnswer("AsterOps QA has a blocked release review."), createdAt: "2026-06-06T00:00:00.000Z" },
        { id: "msg-u3", turnId: "turn-3", turnOrdinal: 2, role: "USER", content: third, answerSnapshot: null, createdAt: "2026-06-06T00:00:00.000Z" },
        { id: "msg-a3", turnId: "turn-3", turnOrdinal: 2, role: "ASSISTANT", content: "Board prep has three owner asks.", answerSnapshot: groundedAnswer("Board prep has three owner asks."), createdAt: "2026-06-06T00:00:00.000Z" },
      ],
      turns: [
        {
          id: "turn-1",
          ordinal: 0,
          question: first,
          answer: groundedAnswer("AsterOps QA has a blocked release review."),
          userMessageId: "msg-u1",
          assistantMessageId: "msg-a1",
          createdAt: "2026-06-06T00:00:00.000Z",
          answeredAt: "2026-06-06T00:00:00.000Z",
        },
        {
          id: "turn-2",
          ordinal: 1,
          question: suggested,
          answer: groundedAnswer("Two customer replies changed this week."),
          userMessageId: "msg-u2",
          assistantMessageId: "msg-a2",
          createdAt: "2026-06-06T00:00:00.000Z",
          answeredAt: "2026-06-06T00:00:00.000Z",
        },
        {
          id: "turn-3",
          ordinal: 2,
          question: third,
          answer: groundedAnswer("Board prep has three owner asks."),
          userMessageId: "msg-u3",
          assistantMessageId: "msg-a3",
          createdAt: "2026-06-06T00:00:00.000Z",
          answeredAt: "2026-06-06T00:00:00.000Z",
        },
      ],
    });
    createChatMock.mockResolvedValueOnce(chat);

    await act(async () => {
      renderWithProviders(<BrainPage />);
    });
    fireEvent.change(screen.getByTestId("brain-ask-input"), { target: { value: first } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("brain-ask-submit"));
    });

    expect(screen.getByTestId("turn-question-0")).toHaveTextContent(first);
    expect(screen.getByTestId("turn-question-1")).toHaveTextContent(suggested);
    expect(screen.getByTestId("turn-question-2")).toHaveTextContent(third);
    expect(screen.getAllByTestId("answer-grounded")[0]).toHaveTextContent("AsterOps QA has a blocked release review.");
    expect(screen.getAllByTestId("answer-grounded")[1]).toHaveTextContent("Two customer replies changed this week.");
    expect(screen.getAllByTestId("answer-grounded")[2]).toHaveTextContent("Board prep has three owner asks.");
  });
});
