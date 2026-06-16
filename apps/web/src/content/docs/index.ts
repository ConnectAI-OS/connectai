/**
 * Docs content registry (CON-141). Glob-imports every markdown body under
 * `./pages/*.md` so DocsEngineer (CON-142) can add or fill a page by dropping a
 * `pages/<slug>.md` file, with no import-list edits here. The nav tree + ordering
 * live in ./docsNav.ts; this module turns a slug into a parsed, renderable doc.
 *
 * Contract for DocsEngineer:
 *   - One file per page: `apps/web/src/content/docs/pages/<slug>.md`, where
 *     <slug> matches a `slug` declared in ./docsNav.ts (a v1 entry).
 *   - Optional YAML frontmatter: `title`, `eyebrow`. If `title` is omitted the
 *     first `# H1` line is used.
 *   - Body markdown supports: ## / ### headings (## become the on-page TOC),
 *     paragraphs, `-`/`1.` lists, ```lang fenced code blocks, > blockquote
 *     callouts, and inline [links](url) / **bold** / `code` (see ./docsMarkdown.ts).
 *
 * No em dashes (CLAUDE.md).
 */

import { findDocNavPage } from "./docsNav";
import { parseDoc, type ParsedDoc } from "./docsMarkdown";

// Eager raw import of every page body. Vite resolves this at build time, so the
// set of available pages is fixed in the bundle (no dynamic fetch).
const rawPages = import.meta.glob("./pages/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** slug -> raw markdown, keyed off the filename (`./pages/<slug>.md`). */
const rawBySlug: Record<string, string> = {};
for (const [path, raw] of Object.entries(rawPages)) {
  const slug = path.replace(/^.*\/pages\//, "").replace(/\.md$/, "");
  rawBySlug[slug] = raw;
}

/** Whether a page body exists for this slug (DocsEngineer has authored it). */
export function hasDocContent(slug: string): boolean {
  return slug in rawBySlug;
}

/**
 * Parse and return the doc for a slug, or undefined if the slug is unknown OR has
 * no authored body yet. The caller renders the not-found / coming-soon state.
 */
export function getDocPage(slug: string): ParsedDoc | undefined {
  const raw = rawBySlug[slug];
  if (raw === undefined) return undefined;
  const fallbackTitle = findDocNavPage(slug)?.navLabel ?? slug;
  return parseDoc(raw, fallbackTitle);
}
