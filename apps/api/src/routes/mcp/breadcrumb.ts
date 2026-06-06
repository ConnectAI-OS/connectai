// Shared breadcrumb -> MCP resource_link helpers, used by the search result mapper
// and the generic tool-result mapper (M3). A breadcrumb is the durable
// { provider, externalId, permalink } every governed-raw row carries (database.md
// section 2); the resource_link is the spec-blessed citation block an MCP client
// surfaces for click-back. No em dashes (CLAUDE.md).

export interface Breadcrumb {
  provider?: string;
  externalId?: string;
  permalink?: string;
}

const MAX_DESCRIPTION = 140;

export function asBreadcrumb(value: unknown): Breadcrumb {
  if (typeof value !== "object" || value === null) return {};
  const b = value as Record<string, unknown>;
  const out: Breadcrumb = {};
  if (typeof b["provider"] === "string") out.provider = b["provider"];
  if (typeof b["externalId"] === "string") out.externalId = b["externalId"];
  if (typeof b["permalink"] === "string") out.permalink = b["permalink"];
  return out;
}

export function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

export function linkName(b: Breadcrumb): string {
  const parts = [b.provider, b.externalId].filter(
    (p): p is string => typeof p === "string" && p.length > 0,
  );
  return parts.length > 0 ? parts.join(" ") : "source";
}

export function snippet(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > MAX_DESCRIPTION ? `${collapsed.slice(0, MAX_DESCRIPTION)}...` : collapsed;
}

/** An MCP resource_link content block (structural; matches the SDK content union). */
export interface ResourceLinkBlock {
  type: "resource_link";
  uri: string;
  name: string;
  description: string;
  mimeType: string;
  annotations: { audience: ("user" | "assistant")[]; lastModified?: string };
}

/**
 * Build a resource_link from a citation/breadcrumb, or null if there is no
 * permalink to link to. `description` is the snippet shown for the link.
 */
export function breadcrumbResourceLink(
  citation: unknown,
  description: string,
  lastModified?: string,
): ResourceLinkBlock | null {
  const b = asBreadcrumb(citation);
  if (!b.permalink) return null;
  return {
    type: "resource_link",
    uri: b.permalink,
    name: linkName(b),
    description: snippet(description),
    mimeType: "text/plain",
    annotations: {
      audience: ["user", "assistant"],
      ...(lastModified ? { lastModified } : {}),
    },
  };
}
