/**
 * MarketingPage (redesign) tests.
 *
 * The marketing page was rebuilt from the Marketing.dc.html design handoff: a
 * full landing page (hero with a tab-switching agent demo, "Built for", pricing,
 * comparison, FAQ, footer) replacing the prior query-preview hero. These tests
 * lock the new structure, the editor tab switcher, the FAQ accordion, and the
 * auth-mode-aware Get started routing, and assert the old query-preview surface
 * is gone.
 *
 * The agent demo runs on timers; we use fake timers so the animation never
 * advances during assertions (static content and tool state are phase
 * independent), mirroring the prior test's timer discipline.
 *
 * No em dashes (CLAUDE.md).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, screen, fireEvent } from "@testing-library/react";

import { renderWithProviders } from "@/test/render";

import MarketingPage from "@/pages/MarketingPage";

describe("MarketingPage (redesign)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    act(() => {
      vi.runOnlyPendingTimers();
    });
    vi.useRealTimers();
  });

  it("renders the redesigned hero headline and drops the old query-preview surface", () => {
    renderWithProviders(<MarketingPage />);

    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.textContent).toContain("Make your company queryable in");
    expect(h1.textContent).toContain("minutes.");

    // The old marketing query UI and self-host copy shell are gone.
    expect(screen.queryByTestId("brain-ask-input")).not.toBeInTheDocument();
    expect(screen.queryByTestId("marketing-ask-input")).not.toBeInTheDocument();
    expect(screen.queryByTestId("past-chat-rail-toggle")).not.toBeInTheDocument();
    expect(screen.queryByTestId("selfhost-copy-button")).not.toBeInTheDocument();
    expect(screen.queryByText("Self host by running:")).not.toBeInTheDocument();
  });

  it("renders every section of the landing page", () => {
    renderWithProviders(<MarketingPage />);

    expect(screen.getByText("Built for the AI-native startup.")).toBeInTheDocument();
    expect(screen.getByText("Start free. Grow into a brain.")).toBeInTheDocument();
    expect(screen.getByText(/One knowledge layer your whole company/)).toBeInTheDocument();
    expect(screen.getByText("Questions, answered.")).toBeInTheDocument();
    expect(screen.getByText(/© 2026 ConnectAI/)).toBeInTheDocument();
  });

  it("switches the agent window between Cursor, Claude and Codex", () => {
    renderWithProviders(<MarketingPage />);

    // Cursor is the default editor.
    expect(screen.getByText("EXPLORER")).toBeInTheDocument();
    expect(screen.queryByText("Claude Sonnet 4.5")).not.toBeInTheDocument();

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Claude" }));
    });
    expect(screen.getByText("Claude Sonnet 4.5")).toBeInTheDocument();
    expect(screen.queryByText("EXPLORER")).not.toBeInTheDocument();

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Codex" }));
    });
    expect(screen.getByText(/OpenAI Codex/)).toBeInTheDocument();
    expect(screen.queryByText("Claude Sonnet 4.5")).not.toBeInTheDocument();
  });

  it("expands a FAQ answer when its question is clicked", () => {
    renderWithProviders(<MarketingPage />);

    // Substring unique to the FAQ answer (the footer reuses the opening line).
    expect(screen.queryByText(/governed by your approval/)).not.toBeInTheDocument();

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: /What is ConnectAI\?/ }));
    });

    expect(screen.getByText(/governed by your approval/)).toBeInTheDocument();
  });

  it("routes Get started to signup in cloud mode and login in local mode", () => {
    const cloud = renderWithProviders(<MarketingPage />);
    expect(screen.getByRole("link", { name: /get started/i })).toHaveAttribute("href", "/signup");
    cloud.unmount();

    renderWithProviders(<MarketingPage />, { config: { authMode: "local" } });
    expect(screen.getByRole("link", { name: /get started/i })).toHaveAttribute("href", "/login");
  });
});
