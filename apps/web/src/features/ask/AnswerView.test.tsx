// AnswerView component tests (M5b acceptance): citations + freshness render on a
// grounded answer; the typed `declined` textures render as first-class (never a
// blank, never a thrown error); a stale source is flagged. No em dashes
// (CLAUDE.md).
import { describe, it, expect, vi } from "vitest";
import { screen, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import AnswerView from "@/features/ask/AnswerView";
import type { QueryAnswer } from "@/services/generated/api-types";
import { renderWithProviders, assertNoForbiddenFieldInDom } from "@/test/render";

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
        // M6: a source in ACTION_REQUIRED is stale and carries a reconnect prompt.
        stale: actionRequired,
        ...(actionRequired
          ? { reconnectPrompt: "Your Gmail connection needs to be reconnected. This answer draws on the last synced data and may be out of date." }
          : {}),
      },
    ],
  };
}

const coverage: QueryAnswer["coverage"] = { earliestCovered: "2026-05-01T00:00:00.000Z", backfilling: false };

describe("AnswerView", () => {
  it("renders a grounded answer with its citations and a freshness stamp (C-2, C-3)", () => {
    const answer: QueryAnswer = {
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
    renderWithProviders(<AnswerView answer={answer} />);

    expect(screen.getByTestId("answer-grounded")).toBeInTheDocument();
    expect(screen.getByText(/board meeting is on the 15th/)).toBeInTheDocument();
    // Freshness ALWAYS visible (C-3).
    expect(screen.getByTestId("freshness-stamp")).toHaveTextContent("as of last sync");
    expect(screen.getByTestId("coverage-indicator")).toBeInTheDocument();
    // Citations on every answer (C-2): the derived statement + a view-source link.
    expect(screen.getByTestId("answer-citations")).toBeInTheDocument();
    expect(screen.getByTestId("citation-source-0")).toHaveAttribute("href", "https://mail.example/t1");
  });

  it("degrades a dead breadcrumb to the 'derived; source no longer available' state", () => {
    const answer: QueryAnswer = {
      answer: "A fact with no live source. [fct_1]",
      citations: [{ statement: "A derived fact.", breadcrumb: { provider: "gmail", externalId: "t1" } }],
      freshness: freshness(),
      coverage,
      declined: false,
    };
    renderWithProviders(<AnswerView answer={answer} />);
    expect(screen.getByText("derived; source no longer available")).toBeInTheDocument();
  });

  it.each([
    // no-grounding WITH a connected source (freshness() lists one) shows the
    // honest "could not find in your connected data" copy, NOT "nothing connected".
    ["no-grounding", /connected data/i],
    ["coverage-limit", /outside the window/i],
    ["stale", /needs reconnecting/i],
    ["ambiguous", /narrow the question/i],
    // Fix 3: an inference outage renders the "try again" texture, never the no-data copy.
    ["service-unavailable", /try again/i],
  ] as const)("renders the typed declined texture for reason=%s (not a blank, not an error)", (reason, re) => {
    const answer: QueryAnswer = {
      answer: "",
      citations: [],
      freshness: freshness(reason === "stale"),
      coverage,
      declined: true,
      reason,
    };
    renderWithProviders(<AnswerView answer={answer} />);
    expect(screen.getByTestId("answer-declined")).toBeInTheDocument();
    expect(screen.getByTestId(`decline-${reason}`)).toBeInTheDocument();
    expect(screen.getByText(re)).toBeInTheDocument();
    // Freshness is stamped even on a decline.
    expect(screen.getByTestId("freshness-stamp")).toBeInTheDocument();
  });

  it("no-grounding decline does NOT say 'nothing connected' when a source is connected", () => {
    const answer: QueryAnswer = {
      answer: "I don't have anything connected about that yet.",
      citations: [],
      freshness: freshness(), // perSource has one READY GMAIL source
      coverage,
      declined: true,
      reason: "no-grounding",
    };
    renderWithProviders(<AnswerView answer={answer} />);
    const el = screen.getByTestId("decline-no-grounding");
    expect(el).toHaveTextContent(/connected data/i);
    expect(el).not.toHaveTextContent(/nothing is connected/i);
    expect(el).not.toHaveTextContent(/anything connected/i);
  });

  it("no-grounding decline prompts to connect when NO source is connected", () => {
    const empty: QueryAnswer["freshness"] = {
      label: "as of last sync (pending)",
      pending: true,
      asOfClock: "2026-06-02T00:00:00.000Z",
      perSource: [],
    };
    const answer: QueryAnswer = {
      answer: "I don't have anything connected about that yet.",
      citations: [],
      freshness: empty,
      coverage,
      declined: true,
      reason: "no-grounding",
    };
    renderWithProviders(<AnswerView answer={answer} />);
    expect(screen.getByTestId("decline-no-grounding")).toHaveTextContent(/connect a source/i);
  });

  it("capability-gap renders a clickable Connect action to /connections (not dead text)", () => {
    const answer: QueryAnswer = {
      answer: "",
      citations: [],
      freshness: freshness(),
      coverage,
      declined: true,
      reason: "capability-gap",
    };
    renderWithProviders(<AnswerView answer={answer} />);
    expect(screen.getByTestId("decline-capability-gap")).toBeInTheDocument();
    const action = screen.getByTestId("decline-action");
    expect(action).toHaveTextContent(/connect a source/i);
    expect(action.closest("a")).toHaveAttribute("href", "/connections");
  });

  it("flags a contributing stale source inline (REQ-S2: never present stale as current)", () => {
    const answer: QueryAnswer = {
      answer: "An answer that draws on a stale source. [fct_1]",
      citations: [{ statement: "A derived fact.", breadcrumb: { permalink: "https://mail.example/t1" } }],
      freshness: freshness(true),
      coverage,
      declined: false,
    };
    renderWithProviders(<AnswerView answer={answer} />);
    expect(screen.getByTestId("answer-stale-flag")).toHaveTextContent(/Stale: Gmail/);
  });

  it("S4: renders a CLARIFY as the question + option chips, with NO grounded-answer chrome", () => {
    const answer: QueryAnswer = {
      answer: "Which Acme do you mean, Acme Corp or Acme LLC?",
      citations: [],
      freshness: freshness(),
      coverage,
      declined: false,
      clarifying: true,
      options: [{ label: "Acme Corp", ref: "corp" }, { label: "Acme LLC", ref: "llc" }],
    };
    renderWithProviders(<AnswerView answer={answer} />);
    expect(screen.getByTestId("answer-clarify-card")).toBeInTheDocument();
    expect(screen.getByText(/Which Acme do you mean/)).toBeInTheDocument();
    // The chips render as a labelled group of keyboard-operable buttons.
    const group = screen.getByRole("group", { name: /clarifying question/i });
    expect(group).toBeInTheDocument();
    expect(screen.getByTestId("clarify-option-0")).toHaveTextContent("Acme Corp");
    expect(screen.getByTestId("clarify-option-1")).toHaveTextContent("Acme LLC");
    // It is NOT a grounded answer: no freshness/citation chrome.
    expect(screen.queryByTestId("answer-grounded")).not.toBeInTheDocument();
    expect(screen.queryByTestId("freshness-stamp")).not.toBeInTheDocument();
  });

  it("S4: clicking a clarify chip resumes by calling onClarifyOption with that option", async () => {
    const onClarifyOption = vi.fn();
    const answer: QueryAnswer = {
      answer: "Which one?",
      citations: [],
      freshness: freshness(),
      coverage,
      declined: false,
      clarifying: true,
      options: [{ label: "Acme Corp", ref: "corp" }, { label: "Acme LLC", ref: "llc" }],
    };
    renderWithProviders(<AnswerView answer={answer} onClarifyOption={onClarifyOption} />);
    await userEvent.click(screen.getByTestId("clarify-option-1"));
    expect(onClarifyOption).toHaveBeenCalledTimes(1);
    expect(onClarifyOption).toHaveBeenCalledWith({ label: "Acme LLC", ref: "llc" });
  });

  it("S4: a clarify chip is keyboard-operable (Enter activates it)", async () => {
    const onClarifyOption = vi.fn();
    const answer: QueryAnswer = {
      answer: "Which one?",
      citations: [],
      freshness: freshness(),
      coverage,
      declined: false,
      clarifying: true,
      options: [{ label: "Acme Corp", ref: "corp" }],
    };
    renderWithProviders(<AnswerView answer={answer} onClarifyOption={onClarifyOption} />);
    const chip = screen.getByTestId("clarify-option-0");
    // It is a real button (MUI Chip with onClick), so it is focusable + Enter/Space activated.
    expect(chip).toHaveAttribute("role", "button");
    act(() => chip.focus());
    expect(chip).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onClarifyOption).toHaveBeenCalledWith({ label: "Acme Corp", ref: "corp" });
    // Space also activates it (the documented Enter/Space contract).
    await userEvent.keyboard(" ");
    expect(onClarifyOption).toHaveBeenCalledTimes(2);
  });

  it("S4: a DISPLAY-ONLY clarify (no onClarifyOption) renders the chips but they are NOT interactive", () => {
    const answer: QueryAnswer = {
      answer: "Which one?",
      citations: [],
      freshness: freshness(),
      coverage,
      declined: false,
      clarifying: true,
      options: [{ label: "Acme Corp", ref: "corp" }],
    };
    renderWithProviders(<AnswerView answer={answer} />); // no onClarifyOption -> past/resolved clarify
    // The chip text still renders, but it is not a button (no resume from an old, already-answered clarify).
    expect(screen.getByTestId("clarify-option-0")).toHaveTextContent("Acme Corp");
    expect(screen.queryByRole("button", { name: /choose acme corp/i })).not.toBeInTheDocument();
  });

  it("S4: a free-text clarify (no options) renders just the question, no chips", () => {
    const answer: QueryAnswer = {
      answer: "What specifically do you mean?",
      citations: [],
      freshness: freshness(),
      coverage,
      declined: false,
      clarifying: true,
      options: [],
    };
    renderWithProviders(<AnswerView answer={answer} />);
    expect(screen.getByTestId("answer-clarify-card")).toBeInTheDocument();
    expect(screen.getByText(/What specifically/)).toBeInTheDocument();
    expect(screen.queryByTestId("clarify-options")).not.toBeInTheDocument();
  });

  it("renders only derived text + breadcrumb links, never a raw field", () => {
    const answer: QueryAnswer = {
      answer: "A derived answer. [fct_1]",
      citations: [{ statement: "A derived statement.", breadcrumb: { permalink: "https://mail.example/t1" } }],
      freshness: freshness(),
      coverage,
      declined: false,
    };
    const { container } = renderWithProviders(<AnswerView answer={answer} />);
    assertNoForbiddenFieldInDom(container, {
      subjects: ["Re: Q3 board deck"],
      names: ["Jane Doe"],
      addresses: ["jane@acme.com"],
    });
  });

  it("S3b: a best-effort answer renders the caveat banner, associated with the answer via aria-describedby", () => {
    const answer: QueryAnswer = {
      answer: "Best-effort: there was a database outage. [fct_1]",
      caveat: "Heads up: this is a best-effort answer from limited information.",
      citations: [{ statement: "outage report", breadcrumb: { permalink: "https://m/t1" } }],
      freshness: freshness(),
      coverage,
      declined: false,
    };
    renderWithProviders(<AnswerView answer={answer} />);
    const note = screen.getByRole("note", { name: "Answer caveat" });
    expect(note).toHaveTextContent(/best-effort answer/i);
    expect(note).toHaveTextContent(/limited information/);
    // The answer text references the caveat as its description (announced together by a screen reader).
    const body = screen.getByText(/there was a database outage/);
    expect(body).toHaveAttribute("aria-describedby", note.getAttribute("id"));
    // DOM ORDER: the caveat must precede the answer body (announced FIRST), the load-bearing a11y property.
    expect(note.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("S4: a thin answer with drillDown renders per-provider chips that call onDeepen on click", async () => {
    const answer: QueryAnswer = {
      answer: "Best-effort: there was a database outage. [fct_1]",
      caveat: "best-effort answer",
      drillDown: [{ provider: "GMAIL", displayName: "Gmail" }, { provider: "SLACK", displayName: "Slack" }],
      citations: [{ statement: "outage", breadcrumb: { permalink: "https://m/t1" } }],
      freshness: freshness(),
      coverage,
      declined: false,
    };
    const onDeepen = vi.fn();
    renderWithProviders(<AnswerView answer={answer} onDeepen={onDeepen} />);
    expect(screen.getByTestId("drilldown-chips")).toBeInTheDocument();
    await act(async () => {
      await userEvent.click(screen.getByTestId("drilldown-SLACK"));
    });
    expect(onDeepen).toHaveBeenCalledWith("SLACK");
  });

  it("S4: drillDown chips are NOT shown without onDeepen (a past turn in scrollback)", () => {
    const answer: QueryAnswer = {
      answer: "Best-effort answer [fct_1]",
      caveat: "best-effort answer",
      drillDown: [{ provider: "GMAIL", displayName: "Gmail" }],
      citations: [{ statement: "x", breadcrumb: { permalink: "https://m/t1" } }],
      freshness: freshness(),
      coverage,
      declined: false,
    };
    renderWithProviders(<AnswerView answer={answer} />);
    expect(screen.queryByTestId("drilldown-chips")).toBeNull();
  });

  it("S3b: a CONFIDENT answer (no caveat) renders NO caveat banner and no aria-describedby", () => {
    const answer: QueryAnswer = {
      answer: "The board meeting is on the 15th. [fct_1]",
      citations: [{ statement: "board meeting", breadcrumb: { permalink: "https://m/t1" } }],
      freshness: freshness(),
      coverage,
      declined: false,
    };
    renderWithProviders(<AnswerView answer={answer} />);
    expect(screen.queryByTestId("answer-caveat")).toBeNull();
    expect(screen.getByText(/board meeting is on the 15th/)).not.toHaveAttribute("aria-describedby");
  });
});
