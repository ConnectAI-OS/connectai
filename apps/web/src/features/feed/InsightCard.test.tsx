// B1: the InsightCard pillar badge reads the real API pillar, falling back to a
// keyword heuristic only for pre-B1 rows the synthesizer has not classified.
// No em dashes (CLAUDE.md).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen } from "@testing-library/react";

import InsightCard from "@/features/feed/InsightCard";
import { renderWithProviders } from "@/test/render";
import type { Insights } from "@/services/generated/api-types";

vi.mock("@/services/generated/api-client", () => ({
  decideProposal: vi.fn(),
  dismissInsight: vi.fn(),
  draftFromInsight: vi.fn(),
}));

type Insight = Insights["insights"][number];

function insight(overrides: Partial<Insight> = {}): Insight {
  return {
    id: "ins_1",
    insightType: "quiet_thread",
    observation: "A previously active thread has gone quiet.",
    rationale: "No activity in 14 days.",
    confidence: 0.7,
    pillar: null,
    breadcrumb: { provider: "GMAIL", externalId: "t1", permalink: "https://mail.example/t1" },
    relatedEntityId: null,
    createdAt: new Date().toISOString(),
    dismissedAt: null,
    actionable: false,
    hasPendingProposal: false,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("InsightCard pillar badge (B1)", () => {
  it("renders the real API pillar when present", () => {
    renderWithProviders(
      <InsightCard insight={insight({ pillar: "FINANCE" })} onChanged={vi.fn()} onError={vi.fn()} />,
    );
    const badge = screen.getByText("Finance");
    expect(badge).toHaveClass("pillar", "finance");
  });

  it("maps each API pillar enum to its badge", () => {
    const cases: Array<[NonNullable<Insight["pillar"]>, string, string]> = [
      ["SALES", "Sales", "sales"],
      ["OPS", "Operations", "ops"],
      ["MARKETING", "Marketing", "marketing"],
    ];
    for (const [pillar, label, key] of cases) {
      const { unmount } = renderWithProviders(
        <InsightCard insight={insight({ pillar })} onChanged={vi.fn()} onError={vi.fn()} />,
      );
      const badge = screen.getByText(label);
      expect(badge).toHaveClass("pillar", key);
      unmount();
    }
  });

  it("falls back to the keyword heuristic for a null (pre-B1) pillar", () => {
    // insightType 'quiet_thread' with a null pillar has no sales/finance/marketing
    // keyword, so it degrades to Operations rather than rendering nothing.
    renderWithProviders(
      <InsightCard insight={insight({ pillar: null, insightType: "quiet_thread" })} onChanged={vi.fn()} onError={vi.fn()} />,
    );
    const badge = screen.getByText("Operations");
    expect(badge).toHaveClass("pillar", "ops");
  });

  it("the keyword fallback still classifies a sales-shaped null-pillar insight", () => {
    renderWithProviders(
      <InsightCard insight={insight({ pillar: null, insightType: "unanswered_email" })} onChanged={vi.fn()} onError={vi.fn()} />,
    );
    expect(screen.getByText("Sales")).toHaveClass("pillar", "sales");
  });
});
