/**
 * DocsPage tests (CON-141): the /docs route + chrome renders the topbar, the IA
 * nav tree, the markdown content (headings, code blocks, tables), the prev/next
 * pager, and the CON-117-style mobile collapse. Asserts on structure, not exact
 * prose, so DocsEngineer's evolving content (CON-142) does not break it.
 *
 * jsdom has no matchMedia by default, so the desktop layout renders (left-nav +
 * TOC). The mobile-collapse test installs a matchMedia mock that reports the
 * 860px breakpoint as matched, mirroring the console AppShell test (CON-117).
 *
 * No em dashes (CLAUDE.md).
 */
import { afterEach, describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { ThemeProvider } from "@mui/material/styles";

import DocsPage from "@/pages/DocsPage";
import { RuntimeConfigValueProvider } from "@/context/RuntimeConfigContext";
import theme from "@/theme";
import type { RuntimeConfig } from "@/services/generated/api-types";

function mockMatchMedia(matches: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

const FIREBASE_CONFIG: RuntimeConfig = {
  authMode: "firebase",
  publicBaseUrl: "",
  inferenceMode: "hosted",
};

function renderAt(path: string, config: Partial<RuntimeConfig> = {}) {
  return render(
    <ThemeProvider theme={theme}>
      <RuntimeConfigValueProvider config={{ ...FIREBASE_CONFIG, ...config }}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/docs" element={<DocsPage />} />
            <Route path="/docs/:slug" element={<DocsPage />} />
          </Routes>
        </MemoryRouter>
      </RuntimeConfigValueProvider>
    </ThemeProvider>,
  );
}

describe("DocsPage", () => {
  afterEach(() => {
    // @ts-expect-error reset per-test matchMedia override
    delete window.matchMedia;
    window.localStorage.clear();
  });

  it("renders the docs chrome and the default landing page at /docs", () => {
    renderAt("/docs");

    expect(screen.getByTestId("docs-shell")).toBeInTheDocument();
    // Topbar: brand tag + Get started + the Cmd-K search affordance. The GitHub
    // link is intentionally absent (the repo is private; no GitHub anywhere).
    expect(screen.getByText("Docs")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /github/i })).toBeNull();
    expect(screen.getByRole("link", { name: /get started/i })).toHaveAttribute("href", "/signup");
    // The Cmd-K search affordance is present but non-functional (disabled).
    const search = screen.getByRole("button", { name: /search the docs/i });
    expect(search).toBeDisabled();

    // The default landing page is the first v1 funnel page and renders an H1.
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
  });

  it("renders the full IA nav tree: groups, live links, and deferred 'soon' entries", () => {
    renderAt("/docs");

    const nav = document.querySelector(".docs-nav") as HTMLElement;
    expect(nav).toBeInTheDocument();

    // Group headings from IA_PROPOSAL section 2.
    for (const group of ["Get started", "Set up your brain", "Connect", "Reference"]) {
      expect(within(nav).getByText(group)).toBeInTheDocument();
    }

    // v1 pages are navigable links.
    expect(within(nav).getByRole("link", { name: "Introduction" })).toHaveAttribute(
      "href",
      "/docs/introduction",
    );
    expect(within(nav).getByRole("link", { name: "Self-hosting" })).toHaveAttribute(
      "href",
      "/docs/self-hosting",
    );

    // Deferred (P2) pages render as non-link "soon" entries (the nav never points
    // at an empty page).
    expect(within(nav).queryByRole("link", { name: /MCP tools/i })).not.toBeInTheDocument();
    expect(within(nav).getByText("MCP tools")).toBeInTheDocument();
    expect(within(nav).getAllByText("soon").length).toBeGreaterThan(0);
  });

  it("renders an inner page with breadcrumb, code block, table, TOC, and pager", () => {
    renderAt("/docs/self-hosting");

    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();

    // Breadcrumb names the owning group.
    const breadcrumb = document.querySelector(".docs-breadcrumb") as HTMLElement;
    expect(breadcrumb).toHaveTextContent("Set up your brain");

    // Dark code blocks from ```bash fences.
    expect(document.querySelector(".docs-content .code code")).toBeInTheDocument();

    // GFM tables in the content render as real <table>s (not raw pipe text).
    expect(document.querySelector(".docs-content table.docs-table")).toBeInTheDocument();
    expect(document.querySelector(".docs-content")?.textContent).not.toContain("| --- |");

    // On-page TOC lists the H2 sections.
    const toc = document.querySelector(".docs-toc") as HTMLElement;
    expect(within(toc).getByRole("link", { name: /prerequisites/i })).toBeInTheDocument();

    // Prev/next pager points within the live funnel order (prev = Quickstart).
    const pager = document.querySelector(".pager") as HTMLElement;
    expect(within(pager).getByText(/quickstart/i)).toBeInTheDocument();
  });

  it("shows a 'coming soon' state for a known-but-unauthored (P2) slug", () => {
    renderAt("/docs/mcp-tools");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/coming soon/i);
  });

  it("routes Get started to login in local mode", () => {
    renderAt("/docs", { authMode: "local" });
    expect(screen.getByRole("link", { name: /get started/i })).toHaveAttribute("href", "/login");
  });

  it("collapses the nav behind a Menu bar at mobile widths and toggles it open (CON-117)", () => {
    mockMatchMedia(true); // report the <=860px breakpoint as matched

    renderAt("/docs/self-hosting");

    // The desktop left-nav is gone; a sticky Menu bar is the entry point.
    expect(document.querySelector(".docs-nav:not(.docs-nav--drawer)")).not.toBeInTheDocument();

    const menu = screen.getByRole("button", { name: /menu/i });
    expect(menu).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector(".docs-nav--drawer")).not.toBeInTheDocument();

    // Opening the drawer surfaces the nav links.
    fireEvent.click(menu);
    expect(menu).toHaveAttribute("aria-expanded", "true");
    const drawer = document.querySelector(".docs-nav--drawer") as HTMLElement;
    expect(drawer).toBeInTheDocument();
    expect(within(drawer).getByRole("link", { name: "Self-hosting" })).toBeInTheDocument();
  });
});
