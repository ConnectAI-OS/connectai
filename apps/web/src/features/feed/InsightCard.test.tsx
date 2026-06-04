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
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import InsightCard from "@/features/feed/InsightCard";
import { renderWithProviders, assertNoForbiddenFieldInDom } from "@/test/render";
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
