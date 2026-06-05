import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, fireEvent, waitFor } from "@testing-library/react";

import type { QueryAnswer } from "@/services/generated/api-types";
import { renderWithProviders } from "@/test/render";

const { answerQuestionMock } = vi.hoisted(() => ({ answerQuestionMock: vi.fn() }));

vi.mock("@/services/generated/api-client", () => ({
  answerQuestion: answerQuestionMock,
}));

import MarketingPage from "@/pages/MarketingPage";

function groundedAnswer(): QueryAnswer {
  return {
    answer: "Pipeline changed this week because three customers replied and one follow-up is stale.",
    citations: [],
    freshness: {
      label: "as of last sync",
      pending: false,
      asOfClock: "2026-06-04T00:00:00.000Z",
      perSource: [{ provider: "GMAIL", status: "READY", lastSyncedAt: null, actionRequired: false, stale: false }],
    },
    coverage: { earliestCovered: null, backfilling: false },
    declined: false,
  };
}

describe("MarketingPage query preview", () => {
  beforeEach(() => {
    answerQuestionMock.mockReset();
  });

  it("uses the shared query flow without the past chats button", async () => {
    answerQuestionMock.mockResolvedValueOnce(groundedAnswer());
    renderWithProviders(<MarketingPage />);

    expect(screen.queryByTestId("past-chat-rail-toggle")).not.toBeInTheDocument();

    fireEvent.change(screen.getByTestId("brain-ask-input"), { target: { value: "what changed this week" } });
    fireEvent.click(screen.getByTestId("brain-ask-submit"));

    await waitFor(() => {
      expect(answerQuestionMock).toHaveBeenCalledWith({ question: "what changed this week" });
    });
    expect(await screen.findByTestId("answer-grounded")).toHaveTextContent("Pipeline changed this week");
  });
});
