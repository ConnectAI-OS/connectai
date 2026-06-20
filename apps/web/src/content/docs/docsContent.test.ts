/**
 * Docs content guards (CON docs streamline). Parses every authored page through
 * the real renderer and asserts two invariants: no GitHub links leak into the
 * user-facing docs (the repo is private), and the new visual blocks (mermaid
 * diagrams, image screenshots) actually parse as blocks rather than prose.
 *
 * No em dashes (CLAUDE.md).
 */
import { describe, it, expect } from "vitest";

import { parseDoc, type DocBlock } from "./docsMarkdown";

const rawPages = import.meta.glob("./pages/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const pages = Object.entries(rawPages).map(([path, raw]) => ({
  slug: path.replace(/^.*\/pages\//, "").replace(/\.md$/, ""),
  raw,
}));

function blocksFor(raw: string): DocBlock[] {
  return parseDoc(raw, "fallback").blocks;
}

describe("docs content", () => {
  it("ships at least the four v1 pages", () => {
    expect(pages.length).toBeGreaterThanOrEqual(4);
  });

  it("contains no github.com or ghcr.io references (private repo, hidden infra)", () => {
    for (const { slug, raw } of pages) {
      expect(raw, `${slug} must not link to github.com`).not.toMatch(/github\.com/);
      expect(raw, `${slug} must not surface ghcr.io`).not.toMatch(/ghcr\.io/);
    }
  });

  it("uses no em dashes (CLAUDE.md)", () => {
    for (const { slug, raw } of pages) {
      expect(raw, `${slug} must not use em dashes`).not.toMatch(/—/);
    }
  });

  it("renders the architecture and setup-flow diagrams as mermaid blocks", () => {
    const intro = blocksFor(rawPages["./pages/introduction.md"]);
    expect(intro.some((b) => b.type === "mermaid")).toBe(true);

    const quickstart = blocksFor(rawPages["./pages/quickstart.md"]);
    expect(quickstart.some((b) => b.type === "mermaid")).toBe(true);
    expect(quickstart.some((b) => b.type === "image")).toBe(true);
  });
});
