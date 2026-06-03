// Marketing page regression tests: public surfaces should use ConnectAI naming
// and the simple home should not link users into the full-page variant.
import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";

import MarketingHomePage from "@/pages/MarketingHomePage";
import MarketingPage from "@/pages/MarketingPage";
import { renderWithProviders } from "@/test/render";

vi.mock("@gsap/react", () => ({
  useGSAP: vi.fn(),
}));

vi.mock("gsap/ScrollTrigger", () => ({
  ScrollTrigger: {
    create: vi.fn(),
  },
}));

vi.mock("gsap", () => ({
  default: {
    from: vi.fn(),
    fromTo: vi.fn(),
    registerPlugin: vi.fn(),
    to: vi.fn(),
    utils: {
      toArray: vi.fn(() => []),
    },
  },
}));

describe("marketing pages", () => {
  it("renders the simple marketing home as ConnectAI without full-page links", () => {
    renderWithProviders(<MarketingHomePage />);

    expect(screen.getByRole("link", { name: /^ConnectAI$/i })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Full page$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^View full page$/i })).not.toBeInTheDocument();
  });

  it("renders the full marketing page brand links and access email as ConnectAI", () => {
    renderWithProviders(<MarketingPage />);

    expect(screen.getAllByRole("link", { name: /^ConnectAI$/i })).toHaveLength(2);
    expect(screen.queryByRole("link", { name: /^CoBrain$/i })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^Request early access$/i })).toHaveAttribute(
      "href",
      "mailto:hello@connectai.ai",
    );
  });
});
