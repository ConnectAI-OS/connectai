# Developer Docs: Content Contract (CON-140 build phase)

> CTO-authored interface so FrontendEngineer (CON-141, chrome + route + renderer) and
> DocsEngineer (CON-142, markdown content) fan out in parallel against one shape.
> Grounded in the existing `apps/web/src/content/blogPosts.ts` convention (markdown
> files imported with `?raw`, frontmatter-parsed at load). No em dashes (CLAUDE.md).
> This is the integration boundary; both engineers code to it, not to each other.

## 1. Why this exists

The fan-out has exactly one integration risk: the boundary between the docs chrome
(FE) and the docs prose (Docs). If both sides agree on file paths, the registry
shape, the page frontmatter, and the markdown feature set up front, they never block
each other and the integration PR is mechanical. This doc pins all four.

## 2. File layout (authoritative)

```
apps/web/src/content/docs/
  introduction.md          # v1 page 1
  quickstart.md            # v1 page 2 (installer golden path)
  self-hosting.md          # v1 page 3 (advanced/manual compose)
  connect-your-agent.md    # v1 page 4 (MCP)
  docsNav.ts               # the nav registry (FE-owned shape, see section 4)
  docs.ts                  # loader: import *.md ?raw, parse, export DocPage[] (FE-owned)
```

- **DocsEngineer owns** the four `.md` files (and any v1 pages added to the funnel).
- **FrontendEngineer owns** `docsNav.ts`, `docs.ts`, the markdown renderer, and the
  route/chrome that consume them. FE also lands stub `.md` files first (one heading +
  a TODO line) so the route renders before content arrives; Docs overwrites the bodies.

This mirrors the blog split: `content/blog/*.md` (prose) + `blogPosts.ts` (loader).

## 3. Page frontmatter (every `.md` file starts with this)

```markdown
---
slug: quickstart
title: Quickstart
group: Get started
order: 2
description: Take a clean machine to a running ConnectAI brain with one command.
---

# Quickstart

...body...
```

Required keys: `slug` (URL segment, kebab-case, unique), `title` (left-nav + H1 +
breadcrumb label), `group` (left-nav group heading, must match a group in `docsNav.ts`),
`order` (sort within the group), `description` (meta description + optional subtitle).
The loader derives the on-page TOC from the body `##`/`###` headings, so authors do
not hand-maintain a TOC.

## 4. The nav registry (`docsNav.ts`, FE-owned shape)

```ts
export type DocGroup = { heading: string; slugs: string[] };

// v1 groups + order. Phase 2 pages are commented placeholders, not shipped.
export const DOCS_NAV: DocGroup[] = [
  { heading: "Get started", slugs: ["introduction", "quickstart"] },
  { heading: "Set up your brain", slugs: ["self-hosting"] },
  { heading: "Connect", slugs: ["connect-your-agent"] },
];
```

`group` in a page's frontmatter MUST equal a `heading` here; `slug` MUST appear in
that group's `slugs`. The route renders groups in array order, pages in each group by
frontmatter `order` (or `slugs` array order; FE picks one and documents it). A page
whose slug is not in any group is a build-time error (catches typos).

## 5. Markdown feature set the renderer MUST support (v1 floor)

DocsEngineer may use only these; FE guarantees they render on the token layer:

- `#`/`##`/`###` headings (serif H1; `##`/`###` feed the on-page TOC with anchor ids)
- paragraphs, `**bold**`, `*italic*`, inline `code`
- fenced code blocks ```` ```bash ```` with a dark code-block style (mockup `docs-inner`)
- ordered + unordered lists (numbered steps are the Quickstart/Self-hosting backbone)
- links `[text](/path)` (internal) and `[text](https://...)` (external)
- an accent callout: a blockquote `> [!NOTE] ...` (or `> **Note:** ...`); FE picks the
  syntax and tells Docs. Used for the installer prerequisites + caveats.

Anything beyond this (tables, tabs, embeds) is Phase 2. Keep the renderer boring;
extend the blog `parseMarkdown`, or add `react-markdown` + a highlight plugin. FE's call.

## 6. Routing contract

- `/docs` redirects to or renders `introduction` (the funnel entry).
- `/docs/:slug` renders the page whose frontmatter `slug` matches; unknown slug -> the
  docs 404 state (not the app-wide `*` redirect).
- prev/next pager walks the flattened `DOCS_NAV` order (group order, then in-group order).

## 7. v1 page assignment (DocsEngineer, CON-142)

| slug | title | group | source to re-home + re-anchor |
|------|-------|-------|-------------------------------|
| `introduction` | Introduction | Get started | `README.md` + `CLAUDE.md` positioning (substrate mental model) |
| `quickstart` | Quickstart | Get started | `packages/selfhost-cli/README.md` golden path `npx @connectai/selfhost run` (confirm flags w/ DXEngineer) |
| `self-hosting` | Self-hosting | Set up your brain | `SELF_HOSTING.md` + `deploy/selfhost/README.md` (advanced/manual compose, env/vault/models) |
| `connect-your-agent` | Connect your agent (MCP) | Connect | `apps/api/src/routes/mcp` + planning MCP material (read-only endpoint, OAuth) |

## 8. Definition of "integrated"

`/docs` renders all four pages through the chrome, the left-nav reflects `DOCS_NAV`,
each page's TOC is derived from its headings, the pager walks the funnel, and QA
(CON-143) can screenshot the whole funnel at desktop + mobile. Docs buttons (marketing
nav + console `NAV_SECTIONS`) reach `/docs`. Cmd-K is a visual affordance only.
