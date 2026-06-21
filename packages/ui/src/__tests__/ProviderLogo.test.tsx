/**
 * ProviderLogo tests: official-mark providers render an inlined SVG data-URI <img>; providers
 * without a vendored mark fall back to a brand-color monogram initial. No em dashes (CLAUDE.md).
 */
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import ProviderLogo from "../primitives/ProviderLogo";
import { PROVIDER_MARKS } from "../primitives/providerMarks";

describe("ProviderLogo", () => {
  it("renders the official brand SVG as a data-URI img for a vendored provider", () => {
    const { container } = render(<ProviderLogo slug="gmail" label="Gmail" />);
    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(img!.getAttribute("data-provider")).toBe("gmail");
    expect(img!.getAttribute("src") ?? "").toMatch(/^data:image\/svg\+xml/);
    // decorative: the provider name is shown as adjacent text, so the mark is hidden from a11y.
    expect(container.querySelector(".provider-logo")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("falls back to a brand-color monogram for a provider without a vendored mark", () => {
    // attio has no official mark in the brand-SVG catalogs, so it renders a monogram.
    expect(PROVIDER_MARKS.attio).toBeUndefined();
    const { container, getByText } = render(<ProviderLogo slug="attio" label="Attio" />);
    expect(container.querySelector("img")).toBeNull();
    const initial = getByText("A");
    expect(initial).toBeInTheDocument();
    // brand color applied inline (jsdom may serialize the hex as rgb()).
    expect(initial.getAttribute("style") ?? "").toMatch(/#1a1a1a|rgb\(26,\s*26,\s*26\)/i);
  });

  it("uses the label initial and a neutral color for an unknown provider", () => {
    const { container, getByText } = render(<ProviderLogo slug="totally-unknown" label="Zeta" />);
    expect(container.querySelector("img")).toBeNull();
    expect(getByText("Z")).toBeInTheDocument();
  });

  it("keeps the official-mark coverage stable (16 vendored providers)", () => {
    expect(Object.keys(PROVIDER_MARKS).sort()).toEqual(
      [
        "calendly",
        "discord",
        "github",
        "gmail",
        "google-calendar",
        "granola",
        "hubspot",
        "intercom",
        "jira",
        "linear",
        "microsoft-365",
        "notion",
        "quickbooks-online",
        "slack",
        "stripe",
        "zoom",
      ].sort(),
    );
  });
});
