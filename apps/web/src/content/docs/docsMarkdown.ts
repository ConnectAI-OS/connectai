/**
 * Minimal markdown -> structured blocks for the /docs renderer (CON-141).
 *
 * Deliberately boring and dependency-free, extending the blog `parseMarkdown`
 * (apps/web/src/pages/BlogPage.tsx) with the few constructs the docs chrome needs:
 * optional YAML frontmatter (eyebrow), fenced code blocks with a language label,
 * blockquote callouts, ordered/unordered lists, H2/H3 headings (H2s become the
 * on-page TOC), and inline links / bold / inline-code. DocsEngineer authors the
 * markdown bodies (CON-142); this parser is the contract for what renders.
 *
 * No em dashes (CLAUDE.md).
 */

export type InlineNode =
  | { type: "text"; value: string }
  | { type: "strong"; value: string }
  | { type: "code"; value: string }
  | { type: "link"; value: string; href: string };

export type DocBlock =
  | { type: "heading"; level: 2 | 3; id: string; text: string }
  | { type: "paragraph"; nodes: InlineNode[] }
  | { type: "list"; ordered: boolean; items: InlineNode[][] }
  | { type: "code"; lang: string; code: string }
  | { type: "callout"; nodes: InlineNode[] }
  | { type: "table"; headers: InlineNode[][]; rows: InlineNode[][][] }
  | { type: "image"; src: string; alt: string }
  | { type: "mermaid"; code: string };

export type TocEntry = { id: string; text: string };

export type ParsedDoc = {
  /** H1 (frontmatter `title` wins, else the first `# ` line, else the slug). */
  title: string;
  /** Optional eyebrow label above the H1 (frontmatter `eyebrow`). */
  eyebrow?: string;
  blocks: DocBlock[];
  /** Every H2 heading, in document order, for the right-rail TOC. */
  toc: TocEntry[];
};

/** Stable, URL-safe id for a heading so the TOC can anchor to it. */
export function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

type Frontmatter = Record<string, string>;

function splitFrontmatter(markdown: string): { frontmatter: Frontmatter; body: string } {
  const match = markdown.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) return { frontmatter: {}, body: markdown };

  const frontmatter: Frontmatter = {};
  for (const line of match[1].split("\n")) {
    const keyValue = line.match(/^([a-zA-Z_][\w-]*):\s*(.*)$/);
    if (keyValue) frontmatter[keyValue[1]] = unquote(keyValue[2]);
  }
  return { frontmatter, body: match[2] };
}

/** Parse inline markdown: [text](href), **bold**, `code`, plain text. */
export function parseInline(text: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  // Order matters: links, then bold, then inline code. The alternation is
  // non-greedy so adjacent spans do not swallow each other.
  const pattern = /\[([^\]]+)\]\(([^)]+)\)|\*\*([^*]+)\*\*|`([^`]+)`/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push({ type: "text", value: text.slice(lastIndex, match.index) });
    }
    if (match[1] !== undefined) {
      nodes.push({ type: "link", value: match[1], href: match[2] });
    } else if (match[3] !== undefined) {
      nodes.push({ type: "strong", value: match[3] });
    } else if (match[4] !== undefined) {
      nodes.push({ type: "code", value: match[4] });
    }
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < text.length) {
    nodes.push({ type: "text", value: text.slice(lastIndex) });
  }
  return nodes.length > 0 ? nodes : [{ type: "text", value: text }];
}

export function parseDoc(markdown: string, fallbackTitle: string): ParsedDoc {
  const { frontmatter, body } = splitFrontmatter(markdown);
  const lines = body.split("\n");
  const blocks: DocBlock[] = [];
  const toc: TocEntry[] = [];
  let title = frontmatter.title ?? "";
  let paragraph: string[] = [];

  function flushParagraph(): void {
    if (paragraph.length === 0) return;
    blocks.push({ type: "paragraph", nodes: parseInline(paragraph.join(" ")) });
    paragraph = [];
  }

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index];
    const line = raw.trim();

    if (!line) {
      flushParagraph();
      continue;
    }

    // H1: the page title (first one wins). Not rendered inline; used for the
    // serif page heading and document.title.
    if (line.startsWith("# ")) {
      flushParagraph();
      if (!title) title = line.slice(2).trim();
      continue;
    }

    // Fenced block: ```lang ... ```. A ```mermaid fence renders as a diagram
    // (architecture / setup-flow); every other lang is a styled code block.
    if (line.startsWith("```")) {
      flushParagraph();
      const lang = line.slice(3).trim();
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith("```")) {
        codeLines.push(lines[index]);
        index += 1;
      }
      const code = codeLines.join("\n");
      if (lang === "mermaid") {
        blocks.push({ type: "mermaid", code });
      } else {
        blocks.push({ type: "code", lang, code });
      }
      continue;
    }

    if (line.startsWith("## ")) {
      flushParagraph();
      const text = line.slice(3).trim();
      const id = slugifyHeading(text);
      blocks.push({ type: "heading", level: 2, id, text });
      toc.push({ id, text });
      continue;
    }

    if (line.startsWith("### ")) {
      flushParagraph();
      const text = line.slice(4).trim();
      blocks.push({ type: "heading", level: 3, id: slugifyHeading(text), text });
      continue;
    }

    // Blockquote -> callout (consume consecutive `>` lines).
    if (line.startsWith(">")) {
      flushParagraph();
      const quoteLines: string[] = [];
      while (index < lines.length && lines[index].trim().startsWith(">")) {
        quoteLines.push(lines[index].trim().replace(/^>\s?/, ""));
        index += 1;
      }
      index -= 1;
      blocks.push({ type: "callout", nodes: parseInline(quoteLines.join(" ")) });
      continue;
    }

    // GFM pipe table: a header row, a `|---|---|` separator, then body rows.
    // The whole catalog of flag/env/tool/right-sizing tables in the docs is
    // genuinely tabular (CON-142), so render real <table>s rather than fall back
    // to raw text. Cells are inline-parsed (links / bold / code).
    if (
      line.startsWith("|") &&
      index + 1 < lines.length &&
      /^\|?[\s:|-]+\|[\s:|-]*$/.test(lines[index + 1].trim()) &&
      lines[index + 1].includes("-")
    ) {
      flushParagraph();
      const splitRow = (row: string): string[] =>
        row
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((cell) => cell.trim());
      const headers = splitRow(line).map(parseInline);
      index += 2; // consume the header row and the separator row
      const rows: InlineNode[][][] = [];
      while (index < lines.length && lines[index].trim().startsWith("|")) {
        rows.push(splitRow(lines[index].trim()).map(parseInline));
        index += 1;
      }
      index -= 1;
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    // Lists: consume consecutive matching items, folding soft-wrapped
    // (lazy-continuation) lines into the current item (CON-145). Without this a
    // wrapped continuation line matches no marker, ends the list, orphans into a
    // stray paragraph, and the next numbered item starts a fresh single-item
    // <ol> so every step renders as "1.". Accumulate raw item text and
    // inline-parse once at the end so a continuation can append to its item.
    if (/^-\s+/.test(line) || /^\d+\.\s+/.test(line)) {
      flushParagraph();
      const ordered = /^\d+\.\s+/.test(line);
      const itemTexts: string[] = [];
      while (index < lines.length) {
        const itemLine = lines[index].trim();
        if (!itemLine) break; // a blank line ends the list
        const marker = ordered
          ? itemLine.match(/^\d+\.\s+(.+)$/)
          : itemLine.match(/^-\s+(.+)$/);
        if (marker) {
          itemTexts.push(marker[1]);
          index += 1;
          continue;
        }
        // A non-blank line that is neither a matching marker nor the start of
        // another block (heading, fence, callout, table, or the other list
        // kind) is a lazy continuation: append it to the current item.
        const startsNewBlock =
          /^-\s+/.test(itemLine) ||
          /^\d+\.\s+/.test(itemLine) ||
          itemLine.startsWith("#") ||
          itemLine.startsWith("```") ||
          itemLine.startsWith(">") ||
          itemLine.startsWith("|");
        if (itemTexts.length > 0 && !startsNewBlock) {
          itemTexts[itemTexts.length - 1] += ` ${itemLine}`;
          index += 1;
          continue;
        }
        break; // belongs to a different block; stop the list
      }
      index -= 1;
      blocks.push({ type: "list", ordered, items: itemTexts.map(parseInline) });
      continue;
    }

    // Standalone image line: `![alt](src)` (with an optional `"title"`) alone on a
    // line is a block-level figure (the docs screenshots). An image embedded in
    // prose stays inline text. The src stops at whitespace so a trailing title is
    // never captured into the URL.
    const imageMatch = line.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/);
    if (imageMatch) {
      flushParagraph();
      blocks.push({ type: "image", alt: imageMatch[1].trim(), src: imageMatch[2].trim() });
      continue;
    }

    paragraph.push(line);
  }

  flushParagraph();

  return {
    title: title || fallbackTitle,
    eyebrow: frontmatter.eyebrow || undefined,
    blocks,
    toc,
  };
}
