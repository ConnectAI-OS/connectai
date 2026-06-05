// C2: the knowledge-bank learning actions are wired to decidePolicy.
//
// A PROPOSED procedural record renders the pending banner + an inline
// Approve/Edit/Reject row; Approve POSTs decidePolicy(CONFIRM), and editing the
// statement then approving POSTs decidePolicy(EDIT, editedStatement) over the
// same path the agent uses (M9). Plus (#93) the Query panel's decline copy.
// No em dashes (CLAUDE.md).
import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, fireEvent, act, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { MemoryRouter } from "react-router-dom";

import BrainPage from "@/features/brain/BrainPage";
import type { QueryAnswer } from "@/services/generated/api-types";
import { renderWithProviders, assertNoForbiddenFieldInDom } from "@/test/render";
import theme from "@/theme";

const decidePolicy = vi.fn();
const listPolicies = vi.fn();
const listBrainEntities = vi.fn();
const answerQuestion = vi.fn();

vi.mock("@/services/generated/api-client", () => ({
  decidePolicy: (...a: unknown[]) => decidePolicy(...a),
  listPolicies: (...a: unknown[]) => listPolicies(...a),
  listBrainEntities: (...a: unknown[]) => listBrainEntities(...a),
  listBrainSuggestions: vi.fn().mockResolvedValue({ suggestions: [] }),
  answerQuestion: (...a: unknown[]) => answerQuestion(...a),
}));

const PROPOSED = {
  id: "pol_1",
  procedureKey: "voice.apology",
  title: "Apology length",
  statement: "Keep apologies to one clause.",
  category: "VOICE" as const,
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

  it("editing then collapsing the editor via Done still sends the EDIT (not a silent CONFIRM)", async () => {
    const user = userEvent.setup();
    renderWithProviders(<BrainPage />);

    await waitFor(() => expect(screen.getByTestId("learning-edit-toggle-pol_1")).toBeInTheDocument());
    await user.click(screen.getByTestId("learning-edit-toggle-pol_1"));
    const edit = screen.getByTestId("learning-edit-pol_1");
    await user.clear(edit);
    await user.type(edit, "Keep apologies to a single short clause.");
    // Collapse the editor ("Done"), then approve: the edit must NOT be dropped.
    await user.click(screen.getByTestId("learning-edit-toggle-pol_1"));
    await user.click(screen.getByTestId("learning-approve-pol_1"));

    await waitFor(() => expect(decidePolicy).toHaveBeenCalledTimes(1));
    expect(decidePolicy).toHaveBeenCalledWith(
      { id: "pol_1" },
      { decision: "EDIT", editedStatement: "Keep apologies to a single short clause." },
    );
  });

  it("an open editor cleared to empty disables Approve (no silent CONFIRM of the original)", async () => {
    const user = userEvent.setup();
    renderWithProviders(<BrainPage />);

    await waitFor(() => expect(screen.getByTestId("learning-edit-toggle-pol_1")).toBeInTheDocument());
    await user.click(screen.getByTestId("learning-edit-toggle-pol_1"));
    await user.clear(screen.getByTestId("learning-edit-pol_1"));
    expect(screen.getByTestId("learning-approve-pol_1")).toBeDisabled();
  });

  it("rejecting a PROPOSED learning sends decidePolicy(REJECT) with no editedStatement", async () => {
    const user = userEvent.setup();
    renderWithProviders(<BrainPage />);

    await waitFor(() => expect(screen.getByTestId("learning-reject-pol_1")).toBeInTheDocument());
    await user.click(screen.getByTestId("learning-reject-pol_1"));

    await waitFor(() => expect(decidePolicy).toHaveBeenCalledTimes(1));
    expect(decidePolicy).toHaveBeenCalledWith({ id: "pol_1" }, { decision: "REJECT" });
  });

  it("reloads the policy list after a successful decision", async () => {
    const user = userEvent.setup();
    renderWithProviders(<BrainPage />);

    await waitFor(() => expect(listPolicies).toHaveBeenCalledTimes(1));
    await user.click(screen.getByTestId("learning-approve-pol_1"));
    // onChanged -> reload() refetches the list so the approved row leaves the pending set.
    await waitFor(() => expect(listPolicies).toHaveBeenCalledTimes(2));
  });

  it("surfaces an error banner when the decision call fails", async () => {
    const user = userEvent.setup();
    decidePolicy.mockReset().mockRejectedValue(new Error("network down"));
    renderWithProviders(<BrainPage />);

    await waitFor(() => expect(screen.getByTestId("learning-approve-pol_1")).toBeInTheDocument());
    await user.click(screen.getByTestId("learning-approve-pol_1"));

    const banner = await screen.findByTestId("learning-error");
    expect(banner).toHaveTextContent(/could not record that decision/i);
  });
});

describe("BrainPage learning actions under StrictMode (alive-ref regression)", () => {
  // The same alive-ref class of bug the live founder-loop caught in InsightCard:
  // under StrictMode the cleanup-only ref stays false on the remount, so the
  // finally's `if (alive.current) setBusy(false)` is skipped and the row stays
  // stuck busy (disabled) after a decision. Render in StrictMode so a regression
  // fails here in CI.
  it("a confirmed learning does not leave the row stuck busy", async () => {
    const user = userEvent.setup();
    render(
      <StrictMode>
        <ThemeProvider theme={theme}>
          <MemoryRouter>
            <BrainPage />
          </MemoryRouter>
        </ThemeProvider>
      </StrictMode>,
    );
    await waitFor(() => expect(screen.getByTestId("learning-approve-pol_1")).toBeInTheDocument());
    await user.click(screen.getByTestId("learning-approve-pol_1"));
    await waitFor(() => expect(decidePolicy).toHaveBeenCalledTimes(1));
    // The row must re-enable after the decision; under the stuck-alive bug the
    // approve button stays disabled forever.
    await waitFor(() => expect(screen.getByTestId("learning-approve-pol_1")).not.toBeDisabled());
  });
});

describe("BrainPage revert an approved learning (B5)", () => {
  it("reverts a CONFIRMED learning via decidePolicy(REVERT)", async () => {
    const user = userEvent.setup();
    listPolicies.mockResolvedValue({
      policies: [
        {
          id: "pol_appr",
          procedureKey: "policy.turnaround",
          title: "Turnaround",
          statement: "Standard turnaround is two business days.",
          category: "POLICY" as const,
          status: "APPROVED" as const,
          isCurrent: true,
          validFrom: "2026-05-01T00:00:00.000Z",
          createdAt: new Date().toISOString(),
        },
      ],
    });
    renderWithProviders(<BrainPage />);

    await waitFor(() => expect(screen.getByTestId("learning-revert-pol_appr")).toBeInTheDocument());
    await user.click(screen.getByTestId("learning-revert-pol_appr"));

    await waitFor(() => expect(decidePolicy).toHaveBeenCalledTimes(1));
    expect(decidePolicy).toHaveBeenCalledWith({ id: "pol_appr" }, { decision: "REVERT" });
  });

  it("surfaces an error banner when the REVERT call fails", async () => {
    const user = userEvent.setup();
    listPolicies.mockResolvedValue({
      policies: [
        {
          id: "pol_appr",
          procedureKey: "policy.turnaround",
          title: "Turnaround",
          statement: "Standard turnaround is two business days.",
          category: "POLICY" as const,
          status: "APPROVED" as const,
          isCurrent: true,
          validFrom: "2026-05-01T00:00:00.000Z",
          createdAt: new Date().toISOString(),
        },
      ],
    });
    // The catch arm: a rejected decidePolicy must surface the error banner, not throw.
    decidePolicy.mockReset().mockRejectedValue(new Error("network down"));
    renderWithProviders(<BrainPage />);

    await waitFor(() => expect(screen.getByTestId("learning-revert-pol_appr")).toBeInTheDocument());
    await user.click(screen.getByTestId("learning-revert-pol_appr"));

    const banner = await screen.findByTestId("learning-error");
    expect(banner).toHaveTextContent(/could not revert/i);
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
    const el = await screen.findByTestId("answer-declined");
    expect(el).toHaveTextContent(/connected data/i);
    expect(el).not.toHaveTextContent(/nothing is connected/i);
    expect(el).not.toHaveTextContent(/anything connected/i);
  });

  it("no-grounding prompts to connect when NO source is connected", async () => {
    answerQuestion.mockResolvedValueOnce(declinedAnswer(false));
    await askOnBrain();
    const el = await screen.findByTestId("answer-declined");
    expect(el).toHaveTextContent(/connect a source/i);
  });
});

// The grounded path (moved here from the retired AnswerView when /ask was folded
// into Brain): a grounded answer renders its text, the freshness stamp, and a
// citation with a working view-source link.
describe("BrainPage grounded answer + citations", () => {
  beforeEach(() => {
    listPolicies.mockResolvedValue({ policies: [] });
  });

  function groundedAnswer(): QueryAnswer {
    return {
      answer: "We renew Acme in Q4; the owner confirmed the date last week.",
      citations: [
        { statement: "Acme renews in Q4.", breadcrumb: { provider: "GMAIL", externalId: "t1", permalink: "https://mail.example/t1" } },
      ],
      freshness: {
        label: "as of last sync just now",
        pending: false,
        asOfClock: "2026-06-04T00:00:00.000Z",
        perSource: [{ provider: "GMAIL", status: "READY", lastSyncedAt: "2026-06-04T00:00:00.000Z", actionRequired: false, stale: false }],
      },
      coverage: { earliestCovered: "2026-01-01T00:00:00.000Z", backfilling: false },
      declined: false,
      reason: null,
    } as QueryAnswer;
  }

  it("renders the grounded answer, the freshness stamp, and a citation view-source link", async () => {
    answerQuestion.mockResolvedValueOnce(groundedAnswer());
    await askOnBrain();
    const grounded = await screen.findByTestId("answer-grounded");
    expect(grounded).toHaveTextContent(/renew Acme in Q4/);
    expect(screen.getByTestId("freshness-stamp")).toHaveTextContent(/as of last sync/i);
    // The citation renders a live view-source link (the breadcrumb has a permalink).
    const cite = screen.getByTestId("brain-cite-0");
    expect(cite).toHaveAttribute("href", "https://mail.example/t1");
    // Privacy backstop (database.md section 2): the rendered answer surface carries
    // only derived text + breadcrumb labels, never a raw address (this guard moved
    // here from the retired AnswerView test).
    assertNoForbiddenFieldInDom(document.body, { addresses: ["dana@acme.com"] });
  });
});
