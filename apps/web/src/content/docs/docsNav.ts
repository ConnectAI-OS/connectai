/**
 * Developer-docs navigation registry (CON-141, built from the CON-126 mockup +
 * IA_PROPOSAL.md section 2).
 *
 * This is the SOURCE OF TRUTH for the docs left-nav: the groups, their order, the
 * page slug each entry points at, the nav label, and the phase. FrontendEngineer
 * owns this file (the chrome contract); DocsEngineer authors the markdown BODIES
 * in `apps/web/src/content/docs/pages/<slug>.md` against the slugs declared here
 * (sibling CON-142). The two halves are decoupled: adding a page is a nav entry
 * here plus a `<slug>.md` file, no import-list edits (see ./index.ts glob).
 *
 * Phase: "v1" pages are live, navigable, and authored in v1. "P2" pages are shown
 * in the nav for IA completeness but are deferred (no v1 content): they render a
 * muted "soon" badge and are NOT links, so the nav never points at an empty page.
 * (Deviation from the mockup, which pilled "v1" on one entry: marking the DEFERRED
 * set is the load-bearing state for a user, flagged to UXDesigner.)
 *
 * No em dashes (CLAUDE.md).
 */

export type DocPhase = "v1" | "P2";

export type DocNavPage = {
  /** URL segment under /docs/<slug> and the `pages/<slug>.md` filename. */
  slug: string;
  /** Left-nav label (kept short); the page H1 comes from the markdown itself. */
  navLabel: string;
  phase: DocPhase;
};

export type DocNavGroup = {
  /** Group heading shown above its links in the left-nav. */
  label: string;
  pages: DocNavPage[];
};

/**
 * The nav tree. v1 set = the critical setup funnel (IA section 3): Introduction
 * -> Quickstart -> Self-hosting (+ Environment, Vault, Models) -> Connect your
 * agent (MCP). Everything else is P2 (deferred), shown for IA completeness.
 */
export const docsNav: DocNavGroup[] = [
  {
    label: "Get started",
    pages: [
      { slug: "introduction", navLabel: "Introduction", phase: "v1" },
      { slug: "quickstart", navLabel: "Quickstart", phase: "v1" },
    ],
  },
  {
    label: "Set up your brain",
    pages: [
      { slug: "self-hosting", navLabel: "Self-hosting", phase: "v1" },
      { slug: "environment-config", navLabel: "Environment & config", phase: "P2" },
      { slug: "vault-secrets", navLabel: "Vault & secrets", phase: "P2" },
      { slug: "models-right-sizing", navLabel: "Models & right-sizing", phase: "P2" },
    ],
  },
  {
    label: "Connect",
    pages: [
      { slug: "connecting-your-tools", navLabel: "Connecting your tools", phase: "P2" },
      { slug: "connect-paperclip", navLabel: "Connect Paperclip", phase: "P2" },
      { slug: "connect-your-agent-mcp", navLabel: "Connect your agent (MCP)", phase: "v1" },
    ],
  },
  {
    label: "Reference",
    pages: [
      { slug: "mcp-tools", navLabel: "MCP tools", phase: "P2" },
      { slug: "ask-surface", navLabel: "The ask surface", phase: "P2" },
      { slug: "retention-purge", navLabel: "Retention & purge", phase: "P2" },
      { slug: "troubleshooting", navLabel: "Troubleshooting", phase: "P2" },
    ],
  },
];

/** Flat, in-nav-order list of every page (used for prev/next paging + lookups). */
export const docsNavPagesFlat: DocNavPage[] = docsNav.flatMap((group) => group.pages);

/** Flat list of only the live (v1) pages, in nav order, for prev/next paging. */
export const docsLivePagesFlat: DocNavPage[] = docsNavPagesFlat.filter(
  (page) => page.phase === "v1",
);

/** The default docs landing page slug (first live page in the funnel). */
export const DOCS_DEFAULT_SLUG = docsLivePagesFlat[0]?.slug ?? "introduction";

/** Find which group a slug belongs to (for breadcrumbs). Undefined if unknown. */
export function findDocGroup(slug: string): DocNavGroup | undefined {
  return docsNav.find((group) => group.pages.some((page) => page.slug === slug));
}

/** Find a nav page entry by slug. Undefined if the slug is not in the tree. */
export function findDocNavPage(slug: string): DocNavPage | undefined {
  return docsNavPagesFlat.find((page) => page.slug === slug);
}
