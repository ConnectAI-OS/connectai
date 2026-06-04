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
  listPolicies: vi.fn().mockResolvedValue({ policies: [] }),
  listBrainEntities: vi.fn().mockResolvedValue({ entities: [] }),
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
  // act-wrap the initial render (flushes KnowledgeBank's mount fetches) and the
  // submit (flushes the awaited answerQuestion state update), so no state
  // transition lands outside act() and the test emits no act() warning.
  await act(async () => {
    renderWithProviders(<BrainPage />);
  });
  fireEvent.click(screen.getByTestId("brain-seg-query"));
  fireEvent.change(screen.getByTestId("brain-ask-input"), { target: { value: "how many emails this year" } });
  await act(async () => {
    fireEvent.click(screen.getByTestId("brain-ask-submit"));
  });
}

describe("BrainPage decline copy", () => {
  beforeEach(() => answerQuestionMock.mockReset());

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
