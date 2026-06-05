// BrainPage decline-copy wiring test: the Query panel must render the honest
// declineText output (the same helper AnswerView uses), so a no-grounding decline
// never falsely says "nothing connected" when a source is connected. No em dashes.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, fireEvent, act } from "@testing-library/react";

import BrainPage from "@/features/brain/BrainPage";
import type { QueryAnswer } from "@/services/generated/api-types";
import { renderWithProviders } from "@/test/render";

const { answerQuestionMock } = vi.hoisted(() => ({ answerQuestionMock: vi.fn() }));

vi.mock("@/services/generated/api-client", () => ({
  answerQuestion: answerQuestionMock,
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
  beforeEach(() => answerQuestionMock.mockReset());

  it("keeps past chats hidden until the rail button is clicked", async () => {
    await act(async () => {
      renderWithProviders(<BrainPage />);
    });
    expect(screen.getByTestId("past-chat-rail")).toHaveAttribute("aria-hidden", "true");
    fireEvent.click(screen.getByTestId("past-chat-rail-toggle"));
    expect(screen.getByTestId("past-chat-rail")).toHaveAttribute("aria-hidden", "false");
  });

  it("no-grounding does NOT say 'nothing connected' when a source is connected", async () => {
    answerQuestionMock.mockResolvedValueOnce(declinedAnswer(true));
    await askOnBrain();
    const el = await screen.findByTestId("decline-no-grounding");
    expect(el).toHaveTextContent(/connected data/i);
    expect(el).not.toHaveTextContent(/nothing is connected/i);
    expect(el).not.toHaveTextContent(/anything connected/i);
  });

  it("no-grounding prompts to connect when NO source is connected", async () => {
    answerQuestionMock.mockResolvedValueOnce(declinedAnswer(false));
    await askOnBrain();
    const el = await screen.findByTestId("decline-no-grounding");
    expect(el).toHaveTextContent(/connect a source/i);
  });
});
