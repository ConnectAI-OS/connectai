/**
 * docsMarkdown parser tests (CON-141): the renderer contract the docs content
 * (CON-142) is authored against. Locks in the two load-bearing constructs the
 * installer-anchored content needs: fenced code blocks (the command-driven
 * Quickstart) and GFM pipe tables (flag / env / MCP-tool / right-sizing
 * catalogs), plus inline links inside table cells.
 *
 * No em dashes (CLAUDE.md).
 */
import { describe, it, expect } from "vitest";

import { parseDoc, type DocBlock } from "./docsMarkdown";

const SAMPLE = [
  "---",
  "title: Quickstart",
  "eyebrow: Get started",
  "---",
  "# Quickstart",
  "Run the installer.",
  "```bash",
  "npx @connectai/selfhost run",
  "```",
  "## Flags",
  "| Flag | Default | Description |",
  "| --- | --- | --- |",
  "| `--dir` | `~/.connectai` | Install location |",
  "| `--model` | `qwen2.5:1.5b` | Chat, see [models](/docs/models-right-sizing) |",
  "Done.",
].join("\n");

function blockOfType<T extends DocBlock["type"]>(
  blocks: DocBlock[],
  type: T,
): Extract<DocBlock, { type: T }> {
  const found = blocks.find((b) => b.type === type);
  if (!found) throw new Error(`no ${type} block`);
  return found as Extract<DocBlock, { type: T }>;
}

describe("parseDoc", () => {
  it("reads frontmatter title + eyebrow and builds the H2 TOC", () => {
    const doc = parseDoc(SAMPLE, "fallback");
    expect(doc.title).toBe("Quickstart");
    expect(doc.eyebrow).toBe("Get started");
    expect(doc.toc.map((t) => t.id)).toEqual(["flags"]);
  });

  it("parses fenced code blocks with a language label (command-driven Quickstart)", () => {
    const code = blockOfType(parseDoc(SAMPLE, "fallback").blocks, "code");
    expect(code.lang).toBe("bash");
    expect(code.code).toBe("npx @connectai/selfhost run");
  });

  it("parses GFM pipe tables into headers + rows, with inline links in cells", () => {
    const table = blockOfType(parseDoc(SAMPLE, "fallback").blocks, "table");
    expect(table.headers).toHaveLength(3);
    expect(table.rows).toHaveLength(2);
    // The header/separator row is not emitted as a data row.
    expect(table.headers[0]).toEqual([{ type: "text", value: "Flag" }]);
    // Inline parsing runs inside cells: code spans and links both survive.
    expect(table.rows[0][0].some((n) => n.type === "code")).toBe(true);
    expect(table.rows[1][2].some((n) => n.type === "link")).toBe(true);
  });

  it("does not mistake a non-separator pipe line for a table", () => {
    const doc = parseDoc("| just | one | row |\nno separator here", "fallback");
    expect(doc.blocks.some((b) => b.type === "table")).toBe(false);
  });

  // Visual constructs (CON docs streamline): a standalone image line and a
  // ```mermaid fenced diagram. Images carry the screenshots; mermaid carries the
  // architecture / setup-flow diagrams. Both are block-level (own line / own fence).
  it("parses a standalone image line into an image block", () => {
    const doc = parseDoc("![Setup console](/docs/setup-token.png)", "fallback");
    const image = blockOfType(doc.blocks, "image");
    expect(image.src).toBe("/docs/setup-token.png");
    expect(image.alt).toBe("Setup console");
  });

  it("ignores an optional image title and keeps src clean", () => {
    const doc = parseDoc('![Setup](/docs/x.png "a title")', "fallback");
    const image = blockOfType(doc.blocks, "image");
    expect(image.src).toBe("/docs/x.png");
    expect(image.alt).toBe("Setup");
  });

  it("does not treat an image inside prose as a block (only standalone lines)", () => {
    const doc = parseDoc("see the ![x](/y.png) inline", "fallback");
    expect(doc.blocks.some((b) => b.type === "image")).toBe(false);
    expect(doc.blocks.some((b) => b.type === "paragraph")).toBe(true);
  });

  it("parses a ```mermaid fence into a mermaid block, not a code block", () => {
    const md = ["```mermaid", "graph TD; A-->B;", "B-->C;", "```"].join("\n");
    const doc = parseDoc(md, "fallback");
    expect(doc.blocks.some((b) => b.type === "code")).toBe(false);
    const mermaid = blockOfType(doc.blocks, "mermaid");
    expect(mermaid.code).toBe("graph TD; A-->B;\nB-->C;");
  });

  it("still parses a normal fenced code block as code (not mermaid)", () => {
    const md = ["```bash", "npx @connectai/selfhost run", "```"].join("\n");
    const code = blockOfType(parseDoc(md, "fallback").blocks, "code");
    expect(code.lang).toBe("bash");
  });

  // CON-145: lazy-continuation (soft-wrapped) list items + consecutive ordered
  // items. Content authors wrote valid standard markdown; the renderer must not
  // orphan wrapped lines or restart `<ol>` numbering.
  it("keeps consecutive numbered items in one ordered list (numbering 1..N)", () => {
    const doc = parseDoc("1. First\n2. Second\n3. Third", "fallback");
    const lists = doc.blocks.filter((b) => b.type === "list");
    expect(lists).toHaveLength(1);
    const list = blockOfType(doc.blocks, "list");
    expect(list.ordered).toBe(true);
    expect(list.items).toHaveLength(3);
    expect(list.items[1]).toEqual([{ type: "text", value: "Second" }]);
  });

  it("folds soft-wrapped continuation lines into the current ordered item", () => {
    // Mirrors Quickstart's "What the installer does": each step wraps.
    const md = [
      "1. **Pre-flight.** Verifies a running Docker daemon (and",
      "   does not block) if RAM is low.",
      "2. **Boot.** Pulls the prebuilt images, brings up the stack,",
      "   and waits for /health.",
    ].join("\n");
    const doc = parseDoc(md, "fallback");
    const lists = doc.blocks.filter((b) => b.type === "list");
    expect(lists).toHaveLength(1);
    // No continuation line orphaned into a stray paragraph.
    expect(doc.blocks.some((b) => b.type === "paragraph")).toBe(false);
    const list = blockOfType(doc.blocks, "list");
    expect(list.items).toHaveLength(2);
    // The wrapped second line is joined into item 1 with a single space.
    const item0 = list.items[0]
      .map((n) => ("value" in n ? n.value : ""))
      .join("");
    expect(item0).toBe(
      "Pre-flight. Verifies a running Docker daemon (and does not block) if RAM is low.",
    );
  });

  it("folds soft-wrapped continuation lines into unordered items too", () => {
    const md = [
      "- The database is Postgres plus",
      "  pgvector (1024-dim embeddings).",
      "- The MCP server is read-only.",
    ].join("\n");
    const doc = parseDoc(md, "fallback");
    expect(doc.blocks.some((b) => b.type === "paragraph")).toBe(false);
    const list = blockOfType(doc.blocks, "list");
    expect(list.ordered).toBe(false);
    expect(list.items).toHaveLength(2);
    const item0 = list.items[0]
      .map((n) => ("value" in n ? n.value : ""))
      .join("");
    expect(item0).toBe("The database is Postgres plus pgvector (1024-dim embeddings).");
  });

  it("ends the list at a blank line and at a new block construct", () => {
    const md = ["1. One", "2. Two", "", "A following paragraph."].join("\n");
    const doc = parseDoc(md, "fallback");
    const list = blockOfType(doc.blocks, "list");
    expect(list.items).toHaveLength(2);
    const para = blockOfType(doc.blocks, "paragraph");
    expect(para.nodes).toEqual([{ type: "text", value: "A following paragraph." }]);
  });
});
