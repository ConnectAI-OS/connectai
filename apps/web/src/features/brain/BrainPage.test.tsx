// C2: the knowledge-bank learning actions are wired to decidePolicy.
//
// A PROPOSED procedural record renders the pending banner + an inline
// Approve/Edit/Reject row; Approve POSTs decidePolicy(CONFIRM), and editing the
// statement then approving POSTs decidePolicy(EDIT, editedStatement) over the
// same path the agent uses (M9). Plus (#93) the Query panel's decline copy.
// No em dashes (CLAUDE.md).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, fireEvent, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import BrainPage from "@/features/brain/BrainPage";
import type { QueryAnswer } from "@/services/generated/api-types";
import { renderWithProviders } from "@/test/render";

const decidePolicy = vi.fn();
const listPolicies = vi.fn();
const listBrainEntities = vi.fn();
const answerQuestion = vi.fn();

vi.mock("@/services/generated/api-client", () => ({
  decidePolicy: (...a: unknown[]) => decidePolicy(...a),
  listPolicies: (...a: unknown[]) => listPolicies(...a),
  listBrainEntities: (...a: unknown[]) => listBrainEntities(...a),
  answerQuestion: (...a: unknown[]) => answerQuestion(...a),
}));

const PROPOSED = {
  id: "pol_1",
  procedureKey: "voice.apology",
  title: "Apology length",
  statement: "Keep apologies to one clause.",
  status: "PROPOSED" as const,
  isCurrent: false,
  validFrom: null,
  createdAt: new Date().toISOString(),
};

beforeEach(() => {
  decidePolicy.mockReset().mockResolvedValue({ procedureId: "pol_1", currentId: "pol_1", status: "APPROVED", procedureKey: "voice.apology", title: "Apology length", statement: PROPOSED.statement });
  listBrainEntities.mockReset().mockResolvedValue({ entities: [] });
  listPolicies.mockReset().mockResolvedValue({ policies: [PROPOSED] });
  answerQuestion.mockReset();
});

describe("BrainPage knowledge-bank learning actions (C2)", () => {
  it("shows the pending banner + approves a PROPOSED learning via decidePolicy(CONFIRM)", async () => {
    const user = userEvent.setup();
    renderWithProviders(<BrainPage />);

    await waitFor(() => expect(screen.getByTestId("learning-pending-banner")).toBeInTheDocument());
    await user.click(screen.getByTestId("learning-approve-pol_1"));

    await waitFor(() => expect(decidePolicy).toHaveBeenCalledTimes(1));
    expect(decidePolicy).toHaveBeenCalledWith({ id: "pol_1" }, { decision: "CONFIRM" });
  });

  it("editing the statement then approving sends decidePolicy(EDIT, editedStatement)", async () => {
    const user = userEvent.setup();
    renderWithProviders(<BrainPage />);

    await waitFor(() => expect(screen.getByTestId("learning-approve-pol_1")).toBeInTheDocument());
    await user.click(screen.getByTestId("learning-edit-toggle-pol_1"));
    const edit = screen.getByTestId("learning-edit-pol_1");
    await user.clear(edit);
    await user.type(edit, "Keep apologies to one short clause.");
    await user.click(screen.getByTestId("learning-approve-pol_1"));

    await waitFor(() => expect(decidePolicy).toHaveBeenCalledTimes(1));
    expect(decidePolicy).toHaveBeenCalledWith(
      { id: "pol_1" },
      { decision: "EDIT", editedStatement: "Keep apologies to one short clause." },
    );
  });
});

// #93: the Query panel renders the honest declineText output (never falsely says
// "nothing connected" when a source IS connected).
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
  fireEvent.click(screen.getByTestId("brain-seg-query"));
  fireEvent.change(screen.getByTestId("brain-ask-input"), { target: { value: "how many emails this year" } });
  await act(async () => {
    fireEvent.click(screen.getByTestId("brain-ask-submit"));
  });
}

describe("BrainPage decline copy (#93)", () => {
  beforeEach(() => {
    // The decline tests exercise the Query panel; keep the knowledge bank empty so
    // no pending banner interferes.
    listPolicies.mockResolvedValue({ policies: [] });
  });

  it("no-grounding does NOT say 'nothing connected' when a source is connected", async () => {
    answerQuestion.mockResolvedValueOnce(declinedAnswer(true));
    await askOnBrain();
    const el = await screen.findByTestId("decline-no-grounding");
    expect(el).toHaveTextContent(/connected data/i);
    expect(el).not.toHaveTextContent(/nothing is connected/i);
    expect(el).not.toHaveTextContent(/anything connected/i);
  });

  it("no-grounding prompts to connect when NO source is connected", async () => {
    answerQuestion.mockResolvedValueOnce(declinedAnswer(false));
    await askOnBrain();
    const el = await screen.findByTestId("decline-no-grounding");
    expect(el).toHaveTextContent(/connect a source/i);
  });
});
