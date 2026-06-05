// A1: InsightCard two-axis renderer tests.
//
// Asserts the ACTION axis (per-actionType draft renderer over editableDraft +
// editableSchema) and the privacy + agent-parity invariants:
//  - email renders a subject/body composer + "Approve and send";
//  - calendar renders an event editor with a CREATE/UPDATE banner +
//    "Approve and schedule", and NEVER renders attendee addresses;
//  - a Granola-sourced insight renders the derived takeaway + a "Granola meeting"
//    breadcrumb chip, never raw transcript text or any address;
//  - Approve POSTs decideProposal(APPROVE); an edit POSTs decideProposal(EDIT)
//    with the edited editableDraft (the same tool-bus path, M9).
//
// No em dashes (CLAUDE.md).
import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { MemoryRouter } from "react-router-dom";

import InsightCard from "@/features/feed/InsightCard";
import { renderWithProviders, assertNoForbiddenFieldInDom } from "@/test/render";
import theme from "@/theme";
import type { Insights, Proposals } from "@/services/generated/api-types";

const decideProposal = vi.fn();
vi.mock("@/services/generated/api-client", () => ({
  decideProposal: (...args: unknown[]) => decideProposal(...args),
  dismissInsight: vi.fn(),
  draftFromInsight: vi.fn(),
}));

type Insight = Insights["insights"][number];
type Proposal = Proposals["proposals"][number];

function insight(overrides: Partial<Insight> = {}): Insight {
  return {
    id: "ins_1",
    insightType: "FOLLOW_UP",
    observation: "In Tuesday's standup you committed to ship the billing rework by Friday.",
    rationale: "You said it in the meeting and it is not yet scheduled.",
    confidence: 0.9,
    pillar: null,
    breadcrumb: { provider: "GRANOLA", externalId: "mtg_1", permalink: "https://granola.so/m/1" },
    relatedEntityId: null,
    createdAt: new Date().toISOString(),
    dismissedAt: null,
    actionable: true,
    hasPendingProposal: true,
    ...overrides,
  };
}

const emailProposal: Proposal = {
  id: "p_email",
  actionType: "draft_and_send_email",
  insightId: "ins_1",
  draftSummary: "A short reply drafted from an insight.",
  editableDraft: { subject: "Re: revised SOW", body: "Hi, attaching the revised SOW now." },
  editableSchema: [
    { key: "subject", label: "Subject", control: "text" },
    { key: "body", label: "Message", control: "textarea", multiline: true },
  ],
  createdAt: new Date().toISOString(),
  state: "PENDING",
};

const calendarProposal: Proposal = {
  id: "p_cal",
  actionType: "create_or_update_calendar_event",
  insightId: "ins_1",
  draftSummary: "A calendar event drafted from an insight.",
  editableDraft: {
    operation: "CREATE",
    title: "Billing rework ship review",
    startTime: "2026-06-12T15:00:00Z",
    endTime: "2026-06-12T15:30:00Z",
    description: "Confirm the billing rework is ready to ship.",
  },
  editableSchema: [
    { key: "operation", label: "Operation", control: "enum", enumOptions: ["CREATE", "UPDATE"] },
    { key: "title", label: "Title", control: "text" },
    { key: "startTime", label: "Start", control: "datetime" },
    { key: "endTime", label: "End", control: "datetime" },
    { key: "description", label: "Description", control: "textarea", multiline: true },
  ],
  createdAt: new Date().toISOString(),
  state: "PENDING",
};

beforeEach(() => {
  decideProposal.mockReset();
  decideProposal.mockResolvedValue({ ledgerEntryId: "led_1", state: "EXECUTED", noop: false });
});

// B1: the pillar badge reads the real API pillar (folded in from #91 at the epic
// integration), falling back to the keyword heuristic for null/pre-B1 rows.
describe("InsightCard pillar badge (B1)", () => {
  it("renders the real API pillar when present", () => {
    renderWithProviders(<InsightCard insight={insight({ pillar: "FINANCE" })} onChanged={vi.fn()} onError={vi.fn()} />);
    expect(screen.getByText("Finance")).toHaveClass("pillar", "finance");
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
      expect(screen.getByText(label)).toHaveClass("pillar", key);
      unmount();
    }
  });

  it("falls back to the keyword heuristic for a null (pre-B1) pillar", () => {
    renderWithProviders(
      <InsightCard insight={insight({ pillar: null, insightType: "quiet_thread" })} onChanged={vi.fn()} onError={vi.fn()} />,
    );
    expect(screen.getByText("Operations")).toHaveClass("pillar", "ops");
  });
});

describe("InsightCard action axis", () => {
  it("renders an email composer (subject + body) with the send verb", () => {
    renderWithProviders(
      <InsightCard insight={insight()} proposal={emailProposal} onChanged={vi.fn()} onError={vi.fn()} />,
    );
    expect(screen.getByTestId("draft-field-subject")).toHaveTextContent("Re: revised SOW");
    expect(screen.getByTestId("draft-field-body")).toHaveTextContent("attaching the revised SOW");
    expect(screen.getByTestId("proposal-approve-p_email")).toHaveTextContent("Approve and send");
  });

  it("renders a calendar event editor with a CREATE banner + the schedule verb", () => {
    renderWithProviders(
      <InsightCard insight={insight()} proposal={calendarProposal} onChanged={vi.fn()} onError={vi.fn()} />,
    );
    expect(screen.getByTestId("evt-banner")).toHaveTextContent("Creates a new event");
    expect(screen.getByTestId("draft-field-title")).toHaveTextContent("Billing rework ship review");
    expect(screen.getByTestId("proposal-approve-p_cal")).toHaveTextContent("Approve and schedule");
  });

  it("Approve as drafted POSTs decideProposal(APPROVE)", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <InsightCard insight={insight()} proposal={emailProposal} onChanged={vi.fn()} onError={vi.fn()} />,
    );
    await user.click(screen.getByTestId("proposal-approve-p_email"));
    await waitFor(() => expect(decideProposal).toHaveBeenCalledTimes(1));
    expect(decideProposal).toHaveBeenCalledWith({ id: "p_email" }, { decision: "APPROVE", editedPayload: undefined });
  });

  it("editing the subject then approving POSTs decideProposal(EDIT) with the edited draft", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <InsightCard insight={insight()} proposal={emailProposal} onChanged={vi.fn()} onError={vi.fn()} />,
    );
    await user.click(screen.getByTestId("proposal-edit-p_email"));
    const subject = screen.getByTestId("draft-field-subject");
    await user.clear(subject);
    await user.type(subject, "Re: SOW v2");
    await user.click(screen.getByTestId("proposal-approve-p_email"));
    await waitFor(() => expect(decideProposal).toHaveBeenCalledTimes(1));
    const [, body] = decideProposal.mock.calls[0]!;
    expect(body.decision).toBe("EDIT");
    expect(body.editedPayload.subject).toBe("Re: SOW v2");
    // The body field is preserved from the derived draft.
    expect(body.editedPayload.body).toBe("Hi, attaching the revised SOW now.");
  });
});

describe("InsightCard renderer registry branches", () => {
  it("renders a calendar UPDATE banner when the operation is UPDATE", () => {
    const updateProposal: Proposal = {
      ...calendarProposal,
      id: "p_cal_upd",
      editableDraft: { ...(calendarProposal.editableDraft as Record<string, unknown>), operation: "UPDATE" },
    };
    renderWithProviders(
      <InsightCard insight={insight()} proposal={updateProposal} onChanged={vi.fn()} onError={vi.fn()} />,
    );
    expect(screen.getByTestId("evt-banner")).toHaveTextContent("Updates an existing event");
  });

  it("renders an enum control as a select and POSTs the chosen option on edit", async () => {
    // The calendar renderer intentionally skips `operation` (the banner drives it,
    // not a free edit), so the enum <select> control is exercised here via a
    // generic-schema action that exposes a real editable enum field.
    const user = userEvent.setup();
    const enumProposal: Proposal = {
      id: "p_enum",
      actionType: "set_deal_stage",
      insightId: "ins_1",
      draftSummary: "A drafted action.",
      editableDraft: { stage: "PROPOSAL" },
      editableSchema: [{ key: "stage", label: "Stage", control: "enum", enumOptions: ["PROPOSAL", "WON", "LOST"] }],
      createdAt: new Date().toISOString(),
      state: "PENDING",
    };
    renderWithProviders(
      <InsightCard insight={insight()} proposal={enumProposal} onChanged={vi.fn()} onError={vi.fn()} />,
    );
    await user.click(screen.getByTestId("proposal-edit-p_enum"));
    const select = screen.getByTestId("draft-field-stage");
    expect(select.tagName).toBe("SELECT");
    await user.selectOptions(select, "WON");
    await user.click(screen.getByTestId("proposal-approve-p_enum"));
    await waitFor(() => expect(decideProposal).toHaveBeenCalledTimes(1));
    const [, body] = decideProposal.mock.calls[0]!;
    expect(body.decision).toBe("EDIT");
    expect(body.editedPayload.stage).toBe("WON");
  });

  it("editing a datetime field POSTs a well-formed ISO scalar (not free text)", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <InsightCard insight={insight()} proposal={calendarProposal} onChanged={vi.fn()} onError={vi.fn()} />,
    );
    await user.click(screen.getByTestId("proposal-edit-p_cal"));
    const start = screen.getByTestId("draft-field-startTime") as HTMLInputElement;
    expect(start.type).toBe("datetime-local");
    // datetime-local takes a local "YYYY-MM-DDTHH:mm"; the card normalizes to ISO.
    await user.clear(start);
    await user.type(start, "2026-06-13T09:30");
    await user.click(screen.getByTestId("proposal-approve-p_cal"));
    await waitFor(() => expect(decideProposal).toHaveBeenCalledTimes(1));
    const [, body] = decideProposal.mock.calls[0]!;
    expect(body.decision).toBe("EDIT");
    // A parseable ISO 8601 instant, not the raw input text.
    expect(Number.isNaN(Date.parse(body.editedPayload.startTime))).toBe(false);
    expect(body.editedPayload.startTime).toMatch(/\dT\d{2}:\d{2}/);
  });

  it("an unknown actionType falls back to a generic schema-driven body + the bare Approve verb", () => {
    const unknownProposal: Proposal = {
      id: "p_unknown",
      actionType: "post_to_slack_channel",
      insightId: "ins_1",
      draftSummary: "A drafted action.",
      editableDraft: { message: "Standup notes are up." },
      editableSchema: [{ key: "message", label: "Message", control: "textarea" }],
      createdAt: new Date().toISOString(),
      state: "PENDING",
    };
    renderWithProviders(
      <InsightCard insight={insight()} proposal={unknownProposal} onChanged={vi.fn()} onError={vi.fn()} />,
    );
    expect(screen.getByTestId("draft-field-message")).toHaveTextContent("Standup notes are up.");
    expect(screen.getByTestId("proposal-approve-p_unknown")).toHaveTextContent("Approve");
    expect(screen.getByTestId("proposal-approve-p_unknown")).not.toHaveTextContent("schedule");
  });

  it("a schemaless action renders the legacy display block and is Approve-only (no Edit, sends APPROVE)", async () => {
    const user = userEvent.setup();
    const legacyProposal: Proposal = {
      id: "p_legacy",
      actionType: "some_future_tool",
      insightId: "ins_1",
      draftSummary: "A drafted action with no editable schema yet.",
      editableDraft: {},
      editableSchema: null,
      createdAt: new Date().toISOString(),
      state: "PENDING",
    };
    renderWithProviders(
      <InsightCard insight={insight()} proposal={legacyProposal} onChanged={vi.fn()} onError={vi.fn()} />,
    );
    expect(screen.getByTestId("draft-legacy")).toHaveTextContent("no editable schema yet");
    // Approve-only: the Edit affordance is hidden when there is no editable surface.
    expect(screen.queryByTestId("proposal-edit-p_legacy")).toBeNull();
    await user.click(screen.getByTestId("proposal-approve-p_legacy"));
    await waitFor(() => expect(decideProposal).toHaveBeenCalledTimes(1));
    expect(decideProposal).toHaveBeenCalledWith({ id: "p_legacy" }, { decision: "APPROVE", editedPayload: undefined });
  });
});

describe("InsightCard edit-buffer reseed on refetch", () => {
  // A stable insight so a rerender does not confound the assertion with churn.
  const stableInsight = insight();
  // Render through the same provider wrapper each time so a rerender reconciles
  // the SAME InsightCard instance (firing the draftSig effect), not a remount.
  function tree(proposal: Proposal) {
    return (
      <ThemeProvider theme={theme}>
        <MemoryRouter>
          <InsightCard insight={stableInsight} proposal={proposal} onChanged={vi.fn()} onError={vi.fn()} />
        </MemoryRouter>
      </ThemeProvider>
    );
  }

  it("reseeds the buffer when a refetch re-derives the same proposal id (not editing)", () => {
    const { rerender } = render(tree(emailProposal));
    expect(screen.getByTestId("draft-field-subject")).toHaveTextContent("Re: revised SOW");
    // Same id, new server-derived subject (the refetch case).
    const refetched: Proposal = {
      ...emailProposal,
      editableDraft: { subject: "Re: revised SOW (v3)", body: "Updated body from the server." },
    };
    rerender(tree(refetched));
    expect(screen.getByTestId("draft-field-subject")).toHaveTextContent("Re: revised SOW (v3)");
  });

  it("does NOT clobber an in-progress edit when a refetch arrives mid-edit", async () => {
    const user = userEvent.setup();
    const { rerender } = render(tree(emailProposal));
    await user.click(screen.getByTestId("proposal-edit-p_email"));
    const subject = screen.getByTestId("draft-field-subject");
    await user.clear(subject);
    await user.type(subject, "My in-progress edit");
    // A refetch lands mid-edit with different server content.
    const refetched: Proposal = {
      ...emailProposal,
      editableDraft: { subject: "Server changed this", body: "Server body." },
    };
    rerender(tree(refetched));
    // The editingRef guard preserves the user's unsaved edit.
    expect((screen.getByTestId("draft-field-subject") as HTMLInputElement).value).toBe("My in-progress edit");
  });
});

describe("InsightCard reject + error paths", () => {
  it("Reject POSTs decideProposal(REJECT) with no edited payload", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <InsightCard insight={insight()} proposal={emailProposal} onChanged={vi.fn()} onError={vi.fn()} />,
    );
    await user.click(screen.getByTestId("proposal-reject-p_email"));
    await waitFor(() => expect(decideProposal).toHaveBeenCalledTimes(1));
    expect(decideProposal).toHaveBeenCalledWith({ id: "p_email" }, { decision: "REJECT", editedPayload: undefined });
  });

  it("surfaces onError when the decide call rejects", async () => {
    const user = userEvent.setup();
    const onError = vi.fn();
    decideProposal.mockRejectedValueOnce(new Error("network down"));
    renderWithProviders(
      <InsightCard insight={insight()} proposal={emailProposal} onChanged={vi.fn()} onError={onError} />,
    );
    await user.click(screen.getByTestId("proposal-approve-p_email"));
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(onError.mock.calls[0]![0]).toMatch(/went wrong/i);
  });

  it("reverting an edit back to the original draft sends APPROVE, not EDIT", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <InsightCard insight={insight()} proposal={emailProposal} onChanged={vi.fn()} onError={vi.fn()} />,
    );
    await user.click(screen.getByTestId("proposal-edit-p_email"));
    const subject = screen.getByTestId("draft-field-subject");
    await user.type(subject, "X");
    await user.clear(subject);
    await user.type(subject, "Re: revised SOW"); // back to the original
    await user.click(screen.getByTestId("proposal-approve-p_email"));
    await waitFor(() => expect(decideProposal).toHaveBeenCalledTimes(1));
    // edited is computed from a diff, so an edit reverted to the original is APPROVE.
    expect(decideProposal.mock.calls[0]![1].decision).toBe("APPROVE");
  });
});

describe("InsightCard source axis + privacy", () => {
  it("renders the derived takeaway + a Granola meeting chip, never raw transcript or addresses", () => {
    const { container } = renderWithProviders(
      <InsightCard insight={insight()} proposal={calendarProposal} onChanged={vi.fn()} onError={vi.fn()} />,
    );
    expect(screen.getByTestId("insight-source")).toHaveTextContent(/Granola\s+meeting/);
    // The privacy backstop: no email address anywhere, and no attendee leaked.
    assertNoForbiddenFieldInDom(container, { addresses: ["dana@acme.com"] });
  });
});

describe("InsightCard under StrictMode (alive-ref regression)", () => {
  // The live founder-loop caught an approve that never reached its "sent" state:
  // under StrictMode the alive ref's setup->cleanup->setup left it stuck false,
  // so decide() returned early before any post-await setState. ALL three post-await
  // branches sit behind the same `if (!alive.current) return` guard, so each is
  // exercised in real StrictMode (the app's actual wrapper) here, not only the e2e.
  function renderStrict(props: { onChanged?: () => void; onError?: (m: string) => void } = {}) {
    return render(
      <StrictMode>
        <ThemeProvider theme={theme}>
          <MemoryRouter>
            <InsightCard
              insight={insight()}
              proposal={emailProposal}
              onChanged={props.onChanged ?? vi.fn()}
              onError={props.onError ?? vi.fn()}
            />
          </MemoryRouter>
        </ThemeProvider>
      </StrictMode>,
    );
  }

  it("after approve, the card reaches its sent state and shows the result", async () => {
    const user = userEvent.setup();
    renderStrict();
    await user.click(screen.getByTestId("proposal-approve-p_email"));
    // The "sent" transition (the post-await setState the stuck ref would swallow).
    expect(await screen.findByTestId("proposal-result-p_email")).toBeInTheDocument();
    expect(screen.getByTestId("proposal-ledger-p_email")).toBeInTheDocument();
  });

  it("after reject, the card transitions to its gone state", async () => {
    const user = userEvent.setup();
    renderStrict();
    await user.click(screen.getByTestId("proposal-reject-p_email"));
    // setState("rejected") collapses the card to the empty "gone" node; with the
    // stuck ref the buttons would remain because the post-await setState is swallowed.
    await waitFor(() => expect(screen.queryByTestId("proposal-reject-p_email")).toBeNull());
  });

  it("on a failed decision, onError still fires", async () => {
    const user = userEvent.setup();
    const onError = vi.fn();
    decideProposal.mockReset().mockRejectedValue(new Error("network down"));
    renderStrict({ onError });
    await user.click(screen.getByTestId("proposal-approve-p_email"));
    // The catch arm is behind the same guard; the stuck ref would swallow onError.
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
  });
});
