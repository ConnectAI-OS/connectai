import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, fireEvent, within } from "@testing-library/react";

import { renderWithProviders } from "@/test/render";

const { answerQuestionMock } = vi.hoisted(() => ({ answerQuestionMock: vi.fn() }));

vi.mock("@/services/generated/api-client", () => ({
  answerQuestion: answerQuestionMock,
}));

import MarketingPage from "@/pages/MarketingPage";

describe("MarketingPage query preview", () => {
  beforeEach(() => {
    answerQuestionMock.mockReset();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, assign: vi.fn() },
    });
  });

  it("uses a marketing-only query UI without past chats and sends ask clicks to sign in", () => {
    renderWithProviders(<MarketingPage />);

    expect(screen.queryByTestId("past-chat-rail-toggle")).not.toBeInTheDocument();
    expect(screen.queryByTestId("brain-ask-input")).not.toBeInTheDocument();
    expect(document.querySelector(".query-preview .query-compact-brand")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /ask your company anything/i })).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText("Ask your company anything")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /make your company queryable in minutes/i })).toBeInTheDocument();
    expect(screen.getByText("minutes.")).toHaveClass("query-hero-green");

    fireEvent.change(screen.getByTestId("marketing-ask-input"), { target: { value: "what changed this week" } });
    fireEvent.click(screen.getByTestId("marketing-ask-submit"));

    expect(answerQuestionMock).not.toHaveBeenCalled();
    expect(window.location.assign).toHaveBeenCalledWith("/login");
  });

  it("nav shows Blog, Talk about Self Hosting, and Get started, with no demo or GitHub buttons", () => {
    renderWithProviders(<MarketingPage />);

    const nav = document.querySelector(".query-marketing-nav") as HTMLElement;
    expect(nav).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Blog" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: /talk about self hosting/i })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: /get started/i })).toBeInTheDocument();

    // CON-141: a Docs pill sits left of Get started and points at the /docs route.
    const docs = within(nav).getByRole("link", { name: "Docs" });
    expect(docs).toBeInTheDocument();
    expect(docs).toHaveAttribute("href", "/docs");

    // Removed: the Schedule-a-demo link (nav + footer) and the GitHub button.
    expect(screen.queryByRole("link", { name: /schedule a demo/i })).not.toBeInTheDocument();
    expect(document.querySelector(".query-github-button")).not.toBeInTheDocument();
  });

  it("offers a 'Let's talk about self hosting' link in the footer, reusing the Calendly URL", () => {
    renderWithProviders(<MarketingPage />);
    // The "Schedule a demo" CTA was renamed to "Talk about Self Hosting" (Calendly); the footer also
    // carries a dedicated "Let's talk about self hosting" link to the same Calendly URL.
    const link = screen.getByRole("link", { name: /let.?s talk about self hosting/i });
    expect(link).toBeInTheDocument();
    expect(link).toHaveAttribute("href", "https://calendly.com/joi-stafr/new-meeting");
  });

  it("places the supported tools marquee at the bottom of the visible hero", () => {
    const { container } = renderWithProviders(<MarketingPage />);

    const hero = container.querySelector(".query-marketing-page > .query-hero");
    const heroContent = container.querySelector(".query-marketing-page > .query-hero .query-marketing-wrap");
    const footer = container.querySelector(".query-marketing-footer");
    const toolStrip = container.querySelector(".query-tool-strip");

    expect(hero).toBeInTheDocument();
    expect(heroContent).toBeInTheDocument();
    expect(footer).toBeInTheDocument();
    expect(toolStrip).toBeInTheDocument();
    expect(hero?.contains(toolStrip)).toBe(true);
    expect(heroContent?.compareDocumentPosition(toolStrip!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(toolStrip?.compareDocumentPosition(footer!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});
