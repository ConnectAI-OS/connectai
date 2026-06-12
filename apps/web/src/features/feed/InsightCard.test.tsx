// InsightCard tests (CON-29): the "Learned from your edit" surface. A draft that
// was personalized by learned preferences renders the chip AND the shifted body;
// a draft with nothing learned renders neither. No em dashes (CLAUDE.md).
import { describe, it, expect, vi } from "vitest";
import { screen } from "@testing-library/react";

// The card imports these mutating ops at module load; stub them so a render-only
// test needs no real API.
vi.mock("@/services/generated/api-client", () => ({
  decideProposal: vi.fn(),
  dismissInsight: vi.fn(),
  draftFromInsight: vi.fn(),
}));

import InsightCard from "@/features/feed/InsightCard";
import type { Insights, Proposals } from "@/services/generated/api-types";
import { renderWithProviders } from "@/test/render";

type Insight = Insights["insights"][number];
type Proposal = Proposals["proposals"][number];

function insight(over: Partial<Insight> = {}): Insight {
  return {
    id: "ins_1",
    insightType: "unanswered_email",
    observation: "A reply is waiting on you.",
    rationale: "A lead has not heard back.",
    confidence: 0.8,
    relatedEntityId: null,
    createdAt: "2026-06-12T12:00:00.000Z",
    dismissedAt: null,
    actionable: true,
    hasPendingProposal: true,
    ...over,
  };
}

function proposal(over: Partial<Proposal> = {}): Proposal {
  return {
    id: "prop_1",
    actionType: "draft_and_send_email",
    insightId: "ins_1",
    draftSummary: "A short reply drafted from this insight, ready for your approval.",
    editableDraft: { subject: "Following up on your message", body: "Thanks. I will get back to you.\n\nBest,\nAlex" },
    personalizedBy: [],
    createdAt: "2026-06-12T12:00:00.000Z",
    state: "PENDING",
    ...over,
  };
}

describe("InsightCard learned-from-edit surface", () => {
  it("shows the chip and the shifted body when the draft was personalized", () => {
    renderWithProviders(
      <InsightCard
        insight={insight()}
        proposal={proposal({ personalizedBy: ["omit_attribution", "signature"] })}
        onChanged={() => {}}
        onError={() => {}}
      />,
    );

    const chip = screen.getByTestId("proposal-learned-prop_1");
    expect(chip).toHaveTextContent(/Learned from your edit/i);
    // The tooltip explains which learned preferences shaped the draft.
    expect(chip).toHaveAttribute(
      "title",
      expect.stringContaining("Skips the ConnectAI attribution"),
    );
    // The personalized body (not the generic summary) is what the founder sees.
    expect(screen.getByText(/Best,/)).toBeInTheDocument();
  });

  it("renders no chip when nothing has been learned yet", () => {
    renderWithProviders(
      <InsightCard
        insight={insight()}
        proposal={proposal({ personalizedBy: [] })}
        onChanged={() => {}}
        onError={() => {}}
      />,
    );
    expect(screen.queryByTestId("proposal-learned-prop_1")).not.toBeInTheDocument();
  });
});
