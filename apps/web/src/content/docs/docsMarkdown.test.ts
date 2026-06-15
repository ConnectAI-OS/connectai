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
});
