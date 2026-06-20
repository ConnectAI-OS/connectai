// The unified MCP citation shape, shared by every read-only tool result mapper.
//
// Every tool attributes each returned row to its own source: a per-item citation
// carrying a human-readable label (provider + date + content snippet), the snippet
// itself, the occurredAt instant, and the durable { provider, externalId, permalink }
// breadcrumb. The label is what an MCP client (Claude / Codex / Cursor) renders as
// the link title, so it must read well on its own. The same McpCitation drives both
// the resource_link content block (the spec-blessed click-back) and the
// structuredContent mirror, so a text-only client and a structured client see the
// same attribution. No em dashes (CLAUDE.md).

import {
  asBreadcrumb,
  snippet as toSnippet,
  toIso,
  type Breadcrumb,
  type ResourceLinkBlock,
} from "./breadcrumb.js";
import { localDate, localizeIso } from "./time-context.js";

// Human-readable provider names. This is a display-only map: unknown providers fall
// back to titleCase (so a new connector renders acceptably without a code change), and
// the authoritative provider set lives in the tool-bus SOURCE_TYPE enum
// (packages/tool-bus/src/tools/queries.ts) / the MCP search sourceTypes. When adding a
// connector, add a nicer label here if titleCase is not ideal.
const PROVIDER_DISPLAY: Record<string, string> = {
  GMAIL: "Gmail",
  CALENDAR: "Google Calendar",
  SLACK: "Slack",
  GRANOLA: "Granola",
};

function titleCase(s: string): string {
  return s
    .toLowerCase()
    .split(/[\s_]+/)
    .filter((w) => w.length > 0)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/** Map a provider code (GMAIL) to a readable name (Gmail); "Source" when absent. */
export function displayProvider(provider?: string): string {
  if (!provider) return "Source";
  return PROVIDER_DISPLAY[provider] ?? titleCase(provider);
}

/** Max snippet length inside the one-line label (the full snippet lives elsewhere). */
const LABEL_SNIPPET_MAX = 80;

/**
 * Compose the human-readable citation label: "Provider · date · snippet". The date
 * is omitted when unknown; the snippet is omitted when empty and truncated when long.
 */
export function citationLabel(b: Breadcrumb, contentSnippet: string, dateStr?: string): string {
  const parts: string[] = [displayProvider(b.provider)];
  if (dateStr) parts.push(dateStr);
  const s = contentSnippet.replace(/\s+/g, " ").trim();
  if (s) parts.push(s.length > LABEL_SNIPPET_MAX ? `${s.slice(0, LABEL_SNIPPET_MAX)}…` : s);
  return parts.join(" · ");
}

/** One per-row source citation, identical in shape across every read-only tool. */
export interface McpCitation {
  /** Stable backing-row id (chunk / fact / entity / row), when the tool exposes one. */
  id?: string;
  /** Human-readable "provider · date · snippet"; the link title a client renders. */
  label: string;
  /** The readable material: governed-raw chunk snippet or the derived statement. */
  snippet: string;
  /** ISO-8601 UTC of the row's occurrence/validity, when known. */
  occurredAt?: string;
  /** Localized display timestamp (added by the timezone layer when a tz is supplied). */
  occurredAtLocal?: string;
  /** { provider, externalId, permalink } for click-back. */
  breadcrumb: Breadcrumb;
}

/**
 * Normalize a tool's raw citation ({ id?, statement, breadcrumb, occurredAt? }) into
 * the shared McpCitation. `occurredAt` may be passed separately (search carries it on
 * the passage, not the citation object). When `timezone` is supplied, the label date is
 * the LOCAL date and an `occurredAtLocal` display string is added; the UTC `occurredAt`
 * is always preserved. With no timezone the label uses the UTC date and there is no
 * occurredAtLocal (byte-identical to the no-tz path).
 */
export function toMcpCitation(
  args: {
    id?: string;
    statement: string;
    breadcrumb: unknown;
    occurredAt?: string | Date;
  },
  timezone?: string,
): McpCitation {
  const b = asBreadcrumb(args.breadcrumb);
  const occurredAt = args.occurredAt !== undefined ? toIso(args.occurredAt) : undefined;
  const snip = toSnippet(args.statement ?? "");
  const occurredAtLocal = occurredAt && timezone ? localizeIso(occurredAt, timezone) : undefined;
  return {
    ...(args.id ? { id: args.id } : {}),
    label: citationLabel(b, snip, occurredAt ? localDate(occurredAt, timezone) : undefined),
    snippet: snip,
    ...(occurredAt ? { occurredAt } : {}),
    ...(occurredAtLocal ? { occurredAtLocal } : {}),
    breadcrumb: b,
  };
}

/**
 * Render a McpCitation as an MCP resource_link (the click-back), or null when there is
 * no permalink. The human-readable label is the link name; the snippet is the
 * description; occurredAt becomes lastModified.
 */
export function citationResourceLink(c: McpCitation): ResourceLinkBlock | null {
  if (!c.breadcrumb.permalink) return null;
  return {
    type: "resource_link",
    uri: c.breadcrumb.permalink,
    name: c.label,
    // Bound the description explicitly (idempotent: McpCitation.snippet is already
    // capped) so a future caller that builds a citation from a full body cannot emit
    // an unbounded resource_link description.
    description: toSnippet(c.snippet),
    mimeType: "text/plain",
    annotations: {
      audience: ["user", "assistant"],
      ...(c.occurredAt ? { lastModified: c.occurredAt } : {}),
    },
  };
}
