// ProposalCard component tests (M5b acceptance): the three decisions call
// decideProposal with the RIGHT body and reflect the returned state + ledger
// confirmation. No em dashes (CLAUDE.md).
import { describe, it, expect, beforeEach, vi } from "vitest";
import { screen, fireEvent, waitFor } from "@testing-library/react";

import ProposalCard from "@/features/feed/ProposalCard";
import type { Proposals } from "@/services/generated/api-types";
import { renderWithProviders } from "@/test/render";
import * as client from "@/services/generated/api-client";

vi.mock("@/services/generated/api-client", () => ({
  decideProposal: vi.fn(),
}));

const decideProposal = client.decideProposal as unknown as ReturnType<typeof vi.fn>;

const proposal: Proposals["proposals"][number] = {
  id: "pra_1",
  actionType: "draft_and_send_email",
  insightId: "ins_1",
  draftSummary: "A short reply drafted from an insight, ready for your approval.",
  editableDraft: { subject: "Following up", body: "Thanks for reaching out." },
  createdAt: "2026-06-02T00:00:00.000Z",
  state: "PENDING",
};

describe("ProposalCard", () => {
  beforeEach(() => {
    decideProposal.mockReset();
  });

  it("Approve calls decideProposal with { decision: 'APPROVE' } and shows the ledger confirmation", async () => {
    decideProposal.mockResolvedValue({
      proposedActionId: "pra_1",
      state: "EXECUTED",
      ledgerEntryId: "ale_123",
      noop: false,
    });
    const onDecided = vi.fn();
    renderWithProviders(<ProposalCard proposal={proposal} onDecided={onDecided} onError={vi.fn()} />);

    fireEvent.click(screen.getByTestId("proposal-approve-pra_1"));

    await waitFor(() => expect(decideProposal).toHaveBeenCalledTimes(1));
    expect(decideProposal).toHaveBeenCalledWith({ id: "pra_1" }, { decision: "APPROVE" });
    await waitFor(() => expect(screen.getByTestId("proposal-result-pra_1")).toBeInTheDocument());
    expect(screen.getByTestId("proposal-ledger-pra_1")).toHaveTextContent("ale_123");
    // onDecided is deferred (the card shows its confirmation first, then refreshes
    // the feed), so wait for it.
    await waitFor(() => expect(onDecided).toHaveBeenCalled(), { timeout: 4000 });
  });

  it("Reject calls decideProposal with { decision: 'REJECT' }", async () => {
    decideProposal.mockResolvedValue({
      proposedActionId: "pra_1",
      state: "REJECTED",
      ledgerEntryId: null,
      noop: false,
    });
    renderWithProviders(<ProposalCard proposal={proposal} onDecided={vi.fn()} onError={vi.fn()} />);

    fireEvent.click(screen.getByTestId("proposal-reject-pra_1"));

    await waitFor(() => expect(decideProposal).toHaveBeenCalledWith({ id: "pra_1" }, { decision: "REJECT" }));
    await waitFor(() => expect(screen.getByTestId("proposal-result-pra_1")).toHaveTextContent(/Rejected/));
  });

  it("Edit sends { decision: 'EDIT', editedPayload } with the edited derived fields", async () => {
    decideProposal.mockResolvedValue({
      proposedActionId: "pra_1",
      state: "EXECUTED",
      ledgerEntryId: "ale_456",
      noop: false,
    });
    renderWithProviders(<ProposalCard proposal={proposal} onDecided={vi.fn()} onError={vi.fn()} />);

    fireEvent.click(screen.getByTestId("proposal-edit-pra_1"));
    fireEvent.change(screen.getByTestId("proposal-edit-body-pra_1"), {
      target: { value: "An edited derived reply." },
    });
    fireEvent.click(screen.getByTestId("proposal-save-edit-pra_1"));

    await waitFor(() => expect(decideProposal).toHaveBeenCalledTimes(1));
    expect(decideProposal).toHaveBeenCalledWith(
      { id: "pra_1" },
      { decision: "EDIT", editedPayload: { subject: "Following up", body: "An edited derived reply." } },
    );
  });

  it("disables the controls while a decision is in flight", async () => {
    let resolve!: (v: unknown) => void;
    decideProposal.mockImplementation(() => new Promise((r) => (resolve = r)));
    renderWithProviders(<ProposalCard proposal={proposal} onDecided={vi.fn()} onError={vi.fn()} />);

    fireEvent.click(screen.getByTestId("proposal-approve-pra_1"));
    await waitFor(() => expect(screen.getByTestId("proposal-reject-pra_1")).toBeDisabled());
    resolve({ proposedActionId: "pra_1", state: "EXECUTED", ledgerEntryId: "ale_1", noop: false });
  });
});
