// BrainWorkbenchOverlay tests: the overlay is a thin client over POST /query.
// It auto-submits the prompt it opens with, renders the grounded answer +
// citations + freshness, renders the typed `declined` texture as first-class,
// and surfaces a thrown ApiError as an inline error (the decline/error split).
// No em dashes (CLAUDE.md).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { MemoryRouter } from "react-router-dom";

import theme from "@/theme";

vi.mock("@/services/generated/api-client", () => ({
  answerQuestion: vi.fn(),
}));

import { answerQuestion } from "@/services/generated/api-client";
import { ApiError } from "@/services/api";
import type { QueryAnswer } from "@/services/generated/api-types";
import { BrainWorkbenchOverlay } from "@/features/brain-workbench";
import { renderWithProviders } from "@/test/render";

const mockedAnswer = vi.mocked(answerQuestion);

function freshness(actionRequired = false): QueryAnswer["freshness"] {
  return {
    label: "as of last sync 2026-06-01T12:00:00.000Z",
    pending: false,
    asOfClock: "2026-06-02T00:00:00.000Z",
    perSource: [
      {
        provider: "GMAIL",
        status: actionRequired ? "ACTION_REQUIRED" : "READY",
        lastSyncedAt: "2026-06-01T12:00:00.000Z",
        actionRequired,
        stale: actionRequired,
        ...(actionRequired ? { reconnectPrompt: "Reconnect Gmail to refresh this answer." } : {}),
      },
    ],
  };
}

const coverage: QueryAnswer["coverage"] = {
  earliestCovered: "2026-05-01T00:00:00.000Z",
  backfilling: false,
};

function grounded(): QueryAnswer {
  return {
    answer: "The board meeting is on the 15th. [fct_1]",
    citations: [
      {
        statement: "The board meeting is scheduled for the 15th.",
        breadcrumb: { provider: "gmail", externalId: "t1", permalink: "https://mail.example/t1" },
      },
    ],
    freshness: freshness(),
    coverage,
    declined: false,
  };
}

function declined(reason: NonNullable<QueryAnswer["reason"]>): QueryAnswer {
  return {
    answer: "",
    citations: [],
    freshness: freshness(reason === "stale"),
    coverage,
    declined: true,
    reason,
  };
}

beforeEach(() => {
  mockedAnswer.mockReset();
});

describe("BrainWorkbenchOverlay", () => {
  it("does not render when closed", () => {
    renderWithProviders(
      <BrainWorkbenchOverlay initialPrompt="anything" isOpen={false} onClose={() => {}} />,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockedAnswer).not.toHaveBeenCalled();
  });

  it("auto-submits the initial prompt and renders the grounded answer + citation + freshness", async () => {
    mockedAnswer.mockResolvedValue(grounded());
    renderWithProviders(
      <BrainWorkbenchOverlay initialPrompt="When is the board meeting?" isOpen onClose={() => {}} />,
    );

    await waitFor(() => expect(screen.getByTestId("answer-grounded")).toBeInTheDocument());
    expect(mockedAnswer).toHaveBeenCalledTimes(1);
    expect(mockedAnswer).toHaveBeenCalledWith({ question: "When is the board meeting?" });
    expect(screen.getByText(/board meeting is on the 15th/)).toBeInTheDocument();
    // Citation breadcrumb becomes a live view-source link.
    expect(screen.getByTestId("wb-citation-source-0")).toHaveAttribute("href", "https://mail.example/t1");
    // Freshness label is stamped in the meta line once grounded.
    expect(screen.getByText(/as of last sync/)).toBeInTheDocument();
  });

  it("renders the typed declined texture (not an error) for reason=no-grounding", async () => {
    mockedAnswer.mockResolvedValue(declined("no-grounding"));
    renderWithProviders(
      <BrainWorkbenchOverlay initialPrompt="something unconnected" isOpen onClose={() => {}} />,
    );

    await waitFor(() => expect(screen.getByTestId("answer-declined")).toBeInTheDocument());
    expect(screen.getByTestId("decline-no-grounding")).toBeInTheDocument();
    expect(screen.getByText(/do not have anything connected/i)).toBeInTheDocument();
    // A decline is NOT an error.
    expect(screen.queryByTestId("brain-workbench-error")).not.toBeInTheDocument();
  });

  it("surfaces a thrown ApiError as an inline error, distinct from a decline", async () => {
    mockedAnswer.mockRejectedValue(new ApiError("Inference is unavailable.", 503));
    renderWithProviders(
      <BrainWorkbenchOverlay initialPrompt="anything" isOpen onClose={() => {}} />,
    );

    await waitFor(() => expect(screen.getByTestId("brain-workbench-error")).toBeInTheDocument());
    expect(screen.getByTestId("brain-workbench-error")).toHaveTextContent("Inference is unavailable.");
    expect(screen.queryByTestId("answer-grounded")).not.toBeInTheDocument();
    expect(screen.queryByTestId("answer-declined")).not.toBeInTheDocument();
  });

  it("offers a reconnect link to /connections on a stale decline", async () => {
    mockedAnswer.mockResolvedValue(declined("stale"));
    renderWithProviders(
      <BrainWorkbenchOverlay initialPrompt="needs a fresh source" isOpen onClose={() => {}} />,
    );

    await waitFor(() => expect(screen.getByTestId("decline-stale")).toBeInTheDocument());
    expect(screen.getByTestId("wb-reconnect")).toHaveAttribute("href", "/connections");
  });

  it("flags a contributing stale source in the header on a grounded answer (REQ-S2)", async () => {
    const stale: QueryAnswer = { ...grounded(), freshness: freshness(true) };
    mockedAnswer.mockResolvedValue(stale);
    renderWithProviders(
      <BrainWorkbenchOverlay initialPrompt="draws on a stale source" isOpen onClose={() => {}} />,
    );

    await waitFor(() => expect(screen.getByTestId("answer-grounded")).toBeInTheDocument());
    // The stale signal is in the freshness meta line, not buried in a rail.
    expect(screen.getByTestId("wb-stale-flag")).toHaveTextContent(/stale: Gmail/i);
  });

  it("supersedes an in-flight ask so a stale resolution never clobbers the newer answer", async () => {
    // Two overlapping requests with controlled resolution order: the FIRST
    // resolves AFTER the second. The reqId guard must keep the second result.
    let resolveFirst: (a: QueryAnswer) => void = () => {};
    let resolveSecond: (a: QueryAnswer) => void = () => {};
    const first = new Promise<QueryAnswer>((r) => {
      resolveFirst = r;
    });
    const second = new Promise<QueryAnswer>((r) => {
      resolveSecond = r;
    });
    mockedAnswer.mockReturnValueOnce(first).mockReturnValueOnce(second);

    const { rerender } = render(
      <ThemeProvider theme={theme}>
        <MemoryRouter>
          <BrainWorkbenchOverlay initialPrompt="first prompt" isOpen onClose={() => {}} />
        </MemoryRouter>
      </ThemeProvider>,
    );
    // Second ask supersedes the first (different prompt, same mounted overlay).
    rerender(
      <ThemeProvider theme={theme}>
        <MemoryRouter>
          <BrainWorkbenchOverlay initialPrompt="second prompt" isOpen onClose={() => {}} />
        </MemoryRouter>
      </ThemeProvider>,
    );
    expect(mockedAnswer).toHaveBeenCalledTimes(2);

    const firstAnswer: QueryAnswer = { ...grounded(), answer: "STALE first answer." };
    const secondAnswer: QueryAnswer = { ...grounded(), answer: "Current second answer." };
    // Resolve out of order: the superseded first lands last.
    resolveSecond(secondAnswer);
    await waitFor(() => expect(screen.getByText("Current second answer.")).toBeInTheDocument());
    resolveFirst(firstAnswer);
    // The stale first resolution must NOT overwrite the second.
    await waitFor(() => expect(screen.getByText("Current second answer.")).toBeInTheDocument());
    expect(screen.queryByText("STALE first answer.")).not.toBeInTheDocument();
  });

  it("does not re-ask when re-rendered with the same initial prompt", async () => {
    mockedAnswer.mockResolvedValue(grounded());
    // Rerender within the SAME provider wrapper so the overlay stays mounted
    // (a wrapper swap would remount it and legitimately re-ask).
    const wrap = (prompt: string) => (
      <ThemeProvider theme={theme}>
        <MemoryRouter>
          <BrainWorkbenchOverlay initialPrompt={prompt} isOpen onClose={() => {}} />
        </MemoryRouter>
      </ThemeProvider>
    );
    const { rerender } = render(wrap("stable prompt"));
    await waitFor(() => expect(screen.getByTestId("answer-grounded")).toBeInTheDocument());

    rerender(wrap("stable prompt"));
    expect(mockedAnswer).toHaveBeenCalledTimes(1);
  });
});
