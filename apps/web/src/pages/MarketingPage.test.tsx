import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, screen, fireEvent, within } from "@testing-library/react";

import { renderWithProviders } from "@/test/render";

const { answerQuestionMock } = vi.hoisted(() => ({ answerQuestionMock: vi.fn() }));

vi.mock("@/services/generated/api-client", () => ({
  answerQuestion: answerQuestionMock,
}));

import MarketingPage from "@/pages/MarketingPage";

describe("MarketingPage query preview", () => {
  beforeEach(() => {
    answerQuestionMock.mockReset();
    vi.useFakeTimers();
    Object.assign(navigator, {
      clipboard: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, assign: vi.fn() },
    });
  });

  afterEach(() => {
    act(() => {
      vi.runOnlyPendingTimers();
    });
    vi.useRealTimers();
  });

  it("uses a marketing-only query UI without past chats and sends ask clicks to sign up in cloud mode", () => {
    renderWithProviders(<MarketingPage />);

    expect(screen.queryByTestId("past-chat-rail-toggle")).not.toBeInTheDocument();
    expect(screen.queryByTestId("brain-ask-input")).not.toBeInTheDocument();
    expect(screen.queryByTestId("query-empty-brand")).not.toBeInTheDocument();
    expect(document.querySelector(".query-preview .query-compact-brand")).not.toBeInTheDocument();
    expect(document.querySelector(".query-preview .query-suggestions")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /ask your company anything/i })).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText("Ask your company anything")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /make your company queryable in minutes/i })).toBeInTheDocument();
    expect(screen.getByText("minutes.")).toHaveClass("query-hero-green");

    fireEvent.change(screen.getByTestId("marketing-ask-input"), { target: { value: "what changed this week" } });
    fireEvent.click(screen.getByTestId("marketing-ask-submit"));

    expect(answerQuestionMock).not.toHaveBeenCalled();
    expect(window.location.assign).toHaveBeenCalledWith("/signup");
  });

  it("nav shows Blog, Docs, and Get started, with no talk-to-us or GitHub buttons", () => {
    renderWithProviders(<MarketingPage />);

    const nav = document.querySelector(".query-marketing-nav") as HTMLElement;
    const links = nav.querySelector(".query-marketing-links") as HTMLElement;
    expect(nav).toBeInTheDocument();
    expect(within(links).getByRole("link", { name: "Blog" })).toBeInTheDocument();
    expect(within(links).getByRole("link", { name: "Docs" })).toBeInTheDocument();
    expect(within(links).getByRole("link", { name: /get started/i })).toBeInTheDocument();

    expect(within(links).getByRole("link", { name: "Docs" })).toHaveAttribute("href", "/docs");
    expect(screen.queryByRole("link", { name: /talk about self hosting/i })).not.toBeInTheDocument();
    expect(document.querySelector(".query-github-button")).not.toBeInTheDocument();
  });

  it("routes Get started to login in local mode", () => {
    renderWithProviders(<MarketingPage />, { config: { authMode: "local" } });

    expect(screen.getByRole("link", { name: /get started/i })).toHaveAttribute("href", "/login");
  });

  it("routes the hero ask submit to login in local mode", () => {
    renderWithProviders(<MarketingPage />, { config: { authMode: "local" } });

    fireEvent.change(screen.getByTestId("marketing-ask-input"), { target: { value: "what changed this week" } });
    fireEvent.click(screen.getByTestId("marketing-ask-submit"));

    expect(window.location.assign).toHaveBeenCalledWith("/login");
  });

  it("renders the self-host command block and copies the runnable npx command", async () => {
    renderWithProviders(<MarketingPage />);

    expect(screen.getByText("Self host by running:")).toBeInTheDocument();
    expect(screen.getByText("npx @connectai/selfhost run")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId("selfhost-copy-button"));
      await Promise.resolve();
    });

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("npx @connectai/selfhost run");

    act(() => {
      vi.runOnlyPendingTimers();
    });
  });

  it("keeps the reduced hero content with no tool scroller or footer section", () => {
    const { container } = renderWithProviders(<MarketingPage />);

    const hero = container.querySelector(".query-marketing-page > .query-hero");
    const heroContent = container.querySelector(".query-marketing-page > .query-hero .query-marketing-wrap");
    const selfHostCommand = container.querySelector(".query-selfhost-cta");

    expect(hero).toBeInTheDocument();
    expect(heroContent).toBeInTheDocument();
    expect(selfHostCommand).toBeInTheDocument();
    expect(hero?.contains(selfHostCommand!)).toBe(true);
    expect(container.querySelector(".query-tool-strip")).not.toBeInTheDocument();
    expect(container.querySelector(".query-tool-carousel")).not.toBeInTheDocument();
    expect(heroContent?.contains(selfHostCommand!)).toBe(true);
    expect(container.querySelector(".query-marketing-footer")).not.toBeInTheDocument();
  });

  it("renders the inline request-tool section after the hero content with the spec copy", () => {
    const { container } = renderWithProviders(<MarketingPage />);

    const hero = container.querySelector(".query-hero");
    const requestSection = container.querySelector(".query-request-section");
    const requestShell = container.querySelector(".query-request-shell");

    expect(requestSection).toBeInTheDocument();
    expect(hero?.compareDocumentPosition(requestSection!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(requestShell).toBeInTheDocument();
    expect(container.querySelector(".query-request-card")).not.toBeInTheDocument();
    expect(screen.getByText("MISSING A TOOL?")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Tell us what your team uses next." })).toBeInTheDocument();
    expect(
      screen.getByText(
        "If your stack is not listed yet, send us the tool name and a link. We use requests like these to prioritize new connectors.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Tool name")).toBeInTheDocument();
    expect(screen.getByLabelText("Tool URL (optional)")).toBeInTheDocument();
    expect(screen.getByLabelText("Work email")).toBeInTheDocument();
    expect(screen.getByText("We only use this to follow up on connector availability.")).toBeInTheDocument();
  });
});
