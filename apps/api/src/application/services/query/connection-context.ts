// S2 (cohesive-query-planner): connection-awareness for the query router.
//
// Two things the planner needs to be grounded in reality: (1) what the workspace has
// CONNECTED right now, and (2) the TOTAL connectable catalog (every provider and the
// episode KINDS it produces). With both, the planner builds queries only over sources that
// exist, can answer "what's connected?", and when a question needs a capability the
// workspace lacks, the router returns an honest capability-gap answer naming the connect
// options + a setup link, instead of a flat "nothing connected" decline.
//
// The catalog is a Record keyed by ExternalProvider, so adding a provider to the enum is a
// COMPILE error here until its kinds are declared: the catalog cannot silently drift from the
// schema. A unit test additionally asserts every declared kind is a real EpisodeKind.
//
// No em dashes (CLAUDE.md).
import { EpisodeKind, ExternalProvider, type PrismaClient } from "@connectai/database";

export interface CatalogEntry {
  readonly displayName: string;
  readonly kinds: readonly EpisodeKind[];
}

/**
 * The connectable catalog: every ExternalProvider -> its display name + the episode kinds it
 * produces. Keyed by ExternalProvider so the type system forces an entry for every provider.
 * Mirrors each connector's capabilities().reads -> EpisodeKind (brain-sinks EPISODE_KIND_BY_READ_KIND).
 */
export const CONNECTOR_CATALOG: Record<ExternalProvider, CatalogEntry> = {
  GMAIL: { displayName: "Gmail", kinds: [EpisodeKind.EMAIL_THREAD] },
  GOOGLE_CALENDAR: { displayName: "Google Calendar", kinds: [EpisodeKind.CALENDAR_EVENT] },
  GRANOLA: { displayName: "Granola", kinds: [EpisodeKind.MEETING_TRANSCRIPT] },
  SLACK: { displayName: "Slack", kinds: [EpisodeKind.CHAT_THREAD] },
  NOTION: { displayName: "Notion", kinds: [EpisodeKind.DOCUMENT] },
  CALENDLY: { displayName: "Calendly", kinds: [EpisodeKind.CALENDAR_EVENT] },
  LINEAR: { displayName: "Linear", kinds: [EpisodeKind.ISSUE_TRACKER_ITEM] },
  GITHUB: { displayName: "GitHub", kinds: [EpisodeKind.ISSUE_TRACKER_ITEM] },
  INTERCOM: { displayName: "Intercom", kinds: [EpisodeKind.SUPPORT_TICKET] },
  QUICKBOOKS_ONLINE: { displayName: "QuickBooks Online", kinds: [EpisodeKind.PAYMENT] },
  JIRA: { displayName: "Jira", kinds: [EpisodeKind.ISSUE_TRACKER_ITEM] },
  ZOOM: { displayName: "Zoom", kinds: [EpisodeKind.MEETING_TRANSCRIPT] },
  STRIPE: { displayName: "Stripe", kinds: [EpisodeKind.PAYMENT] },
  ATTIO: { displayName: "Attio", kinds: [EpisodeKind.CRM_RECORD] },
  HUBSPOT: { displayName: "HubSpot", kinds: [EpisodeKind.CRM_RECORD] },
  DISCORD: { displayName: "Discord", kinds: [EpisodeKind.CHAT_THREAD] },
  MICROSOFT_365: {
    displayName: "Microsoft 365",
    kinds: [
      EpisodeKind.EMAIL_THREAD,
      EpisodeKind.CALENDAR_EVENT,
      EpisodeKind.DOCUMENT,
      EpisodeKind.CHAT_THREAD,
    ],
  },
  PAPERCLIP: { displayName: "Paperclip", kinds: [EpisodeKind.ISSUE_TRACKER_ITEM] },
};

/**
 * Brain-side ConnectorType.key (connectorId) -> the OAuth-side ExternalProvider. The two connection
 * models key differently (Connection.connectorType.key = "gmail"; ProviderConnection.provider =
 * GMAIL), so we normalize the brain-side key to a provider to read the one catalog.
 *
 * The KEYS MUST EXACTLY MATCH the seeded ConnectorType.key values (packages/database/prisma/seed.ts),
 * which are lowercase with UNDERSCORES for multi-word connectors (google_calendar, microsoft_365,
 * quickbooks_online), NOT hyphens (the hyphenated form is the OAuth slug, a different convention). A
 * mismatched key resolves to undefined, drops the connection, and would FALSELY trigger a capability
 * gap on real data. A drift test asserts every value is a real provider, the catalog covers every
 * provider, and every key follows the lowercase-underscore convention.
 */
export const CONNECTOR_ID_TO_PROVIDER: Record<string, ExternalProvider> = {
  gmail: ExternalProvider.GMAIL,
  google_calendar: ExternalProvider.GOOGLE_CALENDAR,
  microsoft_365: ExternalProvider.MICROSOFT_365,
  slack: ExternalProvider.SLACK,
  notion: ExternalProvider.NOTION,
  calendly: ExternalProvider.CALENDLY,
  linear: ExternalProvider.LINEAR,
  github: ExternalProvider.GITHUB,
  intercom: ExternalProvider.INTERCOM,
  quickbooks_online: ExternalProvider.QUICKBOOKS_ONLINE,
  jira: ExternalProvider.JIRA,
  zoom: ExternalProvider.ZOOM,
  stripe: ExternalProvider.STRIPE,
  attio: ExternalProvider.ATTIO,
  hubspot: ExternalProvider.HUBSPOT,
  discord: ExternalProvider.DISCORD,
  granola: ExternalProvider.GRANOLA,
  paperclip: ExternalProvider.PAPERCLIP,
};

/**
 * The inverse of CONNECTOR_ID_TO_PROVIDER: ExternalProvider -> brain ConnectorType.key. Used by the
 * freshness reader to stamp an OAuth-only source (a ProviderConnection with no brain Connection row
 * yet, e.g. sync still pending) with the SAME key form a brain Connection would carry, so the two
 * connection signals (connection context vs freshness) agree on what is connected. The map is a pure
 * inverse (every provider has exactly one key), so it cannot drift from the forward map.
 */
export const PROVIDER_TO_CONNECTOR_KEY: Partial<Record<ExternalProvider, string>> = Object.fromEntries(
  Object.entries(CONNECTOR_ID_TO_PROVIDER).map(([key, provider]) => [provider, key]),
) as Partial<Record<ExternalProvider, string>>;

/** A connection row exists when its status is anything other than NOT_CONNECTED (shared with freshness). */
export function isConnectionPresent(status: string): boolean {
  return status !== "NOT_CONNECTED";
}

export interface ConnectedSource {
  readonly provider: ExternalProvider;
  readonly displayName: string;
  readonly kinds: readonly EpisodeKind[];
  readonly status: string;
}

export interface ConnectionContext {
  /** Distinct present providers (from EITHER the brain Connection or the OAuth ProviderConnection). */
  readonly connected: readonly ConnectedSource[];
  /** The union of kinds the connected providers produce (what the brain can actually answer over). */
  readonly availableKinds: ReadonlySet<EpisodeKind>;
}

/**
 * Distinctive provider BRAND tokens, matched at word boundaries. Deliberately conservative: only
 * unambiguous brand names (never generic words like "calendar", "email", "document", "meeting")
 * so a question is flagged as a capability gap ONLY when it explicitly names a provider, never on
 * a generic topical question. Each maps to its ExternalProvider so we read the one catalog.
 */
export const PROVIDER_NAME_PATTERNS: ReadonlyArray<{ readonly re: RegExp; readonly provider: ExternalProvider }> = [
  { re: /\bslack\b/i, provider: ExternalProvider.SLACK },
  { re: /\bnotion\b/i, provider: ExternalProvider.NOTION },
  { re: /\bgmail\b/i, provider: ExternalProvider.GMAIL },
  { re: /\bgranola\b/i, provider: ExternalProvider.GRANOLA },
  { re: /\blinear\b/i, provider: ExternalProvider.LINEAR },
  { re: /\bgithub\b/i, provider: ExternalProvider.GITHUB },
  { re: /\bjira\b/i, provider: ExternalProvider.JIRA },
  { re: /\bstripe\b/i, provider: ExternalProvider.STRIPE },
  { re: /\bzoom\b/i, provider: ExternalProvider.ZOOM },
  { re: /\bintercom\b/i, provider: ExternalProvider.INTERCOM },
  { re: /\battio\b/i, provider: ExternalProvider.ATTIO },
  { re: /\bhubspot\b/i, provider: ExternalProvider.HUBSPOT },
  { re: /\bcalendly\b/i, provider: ExternalProvider.CALENDLY },
  { re: /\bdiscord\b/i, provider: ExternalProvider.DISCORD },
  { re: /\bquickbooks\b/i, provider: ExternalProvider.QUICKBOOKS_ONLINE },
  { re: /\bpaperclip\b/i, provider: ExternalProvider.PAPERCLIP },
];

/**
 * Providers DELIBERATELY omitted from PROVIDER_NAME_PATTERNS (no distinctive brand token), so the
 * named-provider gap stays conservative. The drift test asserts every ExternalProvider is either
 * matched by a pattern or listed here, so adding a provider to the enum forces a decision.
 *   - GOOGLE_CALENDAR: "calendar" is a generic word, not a distinctive brand token.
 *   - MICROSOFT_365: ambiguous brand, and its kinds overlap connected providers (EMAIL_THREAD,
 *     CALENDAR_EVENT, DOCUMENT, CHAT_THREAD), so a kinds[0]=EMAIL_THREAD gap would mis-fire on a
 *     Gmail-connected workspace. Naming it must NOT deterministically gap.
 *   - PAPERCLIP: "paperclip" is a generic everyday word (the office object, attachment icon), not a
 *     distinctive brand token, so it would false-positive on ordinary questions; and its kind
 *     (ISSUE_TRACKER_ITEM) overlaps connected providers (Linear/GitHub/Jira), so naming it must not
 *     deterministically gap when another issue tracker is connected.
 */
export const PROVIDER_NAME_OMISSIONS: ReadonlySet<ExternalProvider> = new Set([
  ExternalProvider.GOOGLE_CALENDAR,
  ExternalProvider.MICROSOFT_365,
  ExternalProvider.PAPERCLIP,
]);

/**
 * Deterministic capability-gap detection: when a question EXPLICITLY names a provider whose kinds
 * are ALL absent from the connected set, return that provider's primary missing kind so the router
 * answers with the honest "X isn't connected, connect it" capability-gap instead of routing to
 * semantic_search, finding nothing, and degrading to the generic no-grounding decline.
 *
 * Conservative by construction:
 *   - only fires on a distinctive brand token (PROVIDER_NAME_PATTERNS), never a generic word;
 *   - only when NONE of that provider's kinds are available from ANY connected source (so naming
 *     "Linear" when GitHub is connected does NOT gap, because ISSUE_TRACKER_ITEM is available).
 * Does not depend on model compliance, so it holds even when the classifier mislabels the intent.
 */
export function namedProviderGapKind(question: string, ctx: ConnectionContext): EpisodeKind | null {
  for (const { re, provider } of PROVIDER_NAME_PATTERNS) {
    if (!re.test(question)) continue;
    const kinds = CONNECTOR_CATALOG[provider].kinds;
    const anyAvailable = kinds.some((k) => ctx.availableKinds.has(k));
    // Every CONNECTOR_CATALOG entry is constructed with a non-empty kinds array, so kinds[0] is
    // always defined; the function still returns EpisodeKind | null via the no-match fallthrough.
    if (!anyAvailable) return kinds[0];
  }
  return null;
}


/**
 * Load the workspace's connection context. A capability is "present" if EITHER source indicates it:
 * the brain-side Connection (ConnectorType.key, which is what actually produces episodes) OR the
 * OAuth-side ProviderConnection (provider). Using the union avoids a false capability-gap when only
 * one of the two rows exists (e.g. data behind a brain Connection with no ProviderConnection row).
 * Reads ONLY status + the connector key / provider (PII-safe); never a credential, label, or url.
 */
export async function loadConnectionContext(
  workspaceId: string,
  client: PrismaClient,
): Promise<ConnectionContext> {
  const [brainRows, providerRows] = await Promise.all([
    client.connection.findMany({
      where: { workspaceId },
      select: { status: true, connectorType: { select: { key: true } } },
    }),
    client.providerConnection.findMany({
      where: { workspaceId },
      select: { provider: true, status: true },
    }),
  ]);

  // Best present status per provider (so a READY row beats an ACTION_REQUIRED one for the same provider).
  const byProvider = new Map<ExternalProvider, string>();
  const note = (provider: ExternalProvider, status: string): void => {
    if (!isConnectionPresent(status)) return;
    const prev = byProvider.get(provider);
    if (prev === undefined || (prev !== "READY" && status === "READY")) byProvider.set(provider, status);
  };
  for (const r of brainRows) {
    const provider = CONNECTOR_ID_TO_PROVIDER[r.connectorType.key];
    if (provider) note(provider, r.status);
  }
  for (const r of providerRows) note(r.provider, r.status);

  const connected: ConnectedSource[] = [...byProvider.entries()]
    .map(([provider, status]) => ({
      provider,
      displayName: CONNECTOR_CATALOG[provider].displayName,
      kinds: CONNECTOR_CATALOG[provider].kinds,
      status,
    }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
  const availableKinds = new Set<EpisodeKind>();
  for (const c of connected) for (const k of c.kinds) availableKinds.add(k);
  return { connected, availableKinds };
}

/** The display names of every connectable provider that produces `kind` (the connect options for a gap). */
export function providerDisplayNamesForKind(kind: EpisodeKind): string[] {
  const names: string[] = [];
  for (const entry of Object.values(CONNECTOR_CATALOG)) {
    if (entry.kinds.includes(kind)) names.push(entry.displayName);
  }
  return names;
}

/** "Google Calendar, Calendly, or Microsoft 365" from a list of display names. */
export function humanizeOptions(names: readonly string[]): string {
  if (names.length === 0) return "a supported source";
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]} or ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, or ${names[names.length - 1]}`;
}

/**
 * The dynamic block appended to the classifier system prompt so the planner is grounded in the
 * workspace's real connection state. It lists the connected sources + their kinds, the connectable
 * catalog, and instructs the model to emit a `list_connections` meta-intent for "what's connected"
 * and a `capability_gap` meta-intent when the needed kind is not available (the router also detects
 * the gap deterministically, so the meta-intent is an optimization, not the sole safeguard).
 */
export function buildConnectionContextBlock(ctx: ConnectionContext): string {
  const connectedLine =
    ctx.connected.length > 0
      ? ctx.connected
          .map((c) => `${c.displayName} (kinds: ${c.kinds.join(", ")})`)
          .join("; ")
      : "NONE";
  const availableKinds =
    ctx.availableKinds.size > 0 ? [...ctx.availableKinds].join(", ") : "NONE";
  const catalogLine = Object.values(CONNECTOR_CATALOG)
    .map((e) => `${e.displayName} (${e.kinds.join(", ")})`)
    .join("; ");
  return (
    "\n\nWORKSPACE CONNECTIONS (ground every plan in these). " +
    `CONNECTED SOURCES: ${connectedLine}. ` +
    `AVAILABLE KINDS (the only kinds with data): ${availableKinds}. ` +
    `CONNECTABLE CATALOG (provider -> kinds it would add): ${catalogLine}. ` +
    "If the owner asks WHAT IS CONNECTED / what can you see / what sources do you have, return " +
    '{"intent":"list_connections"} (no steps). ' +
    "OTHERWISE, BEFORE choosing any query tool, do a CAPABILITY CHECK in two steps. " +
    "STEP 1, decide which KIND the question needs: a schedule / meeting / calendar / availability " +
    "question needs CALENDAR_EVENT; an email question needs EMAIL_THREAD; a chat / messages question " +
    "needs CHAT_THREAD; a documents / notes question needs DOCUMENT; an issues / tickets question " +
    "needs ISSUE_TRACKER_ITEM or SUPPORT_TICKET; an invoices / payments / revenue question needs " +
    "PAYMENT; a deals / CRM / contacts question needs CRM_RECORD; a recorded-meeting / transcript " +
    "question needs MEETING_TRANSCRIPT. " +
    "STEP 2: if that needed kind is NOT in AVAILABLE KINDS above, return " +
    '{"intent":"capability_gap","neededKind":"<that KIND>"} and STOP (do NOT emit semantic_search, ' +
    "structured_query, or any tool). Only if the needed kind IS available do you choose a query tool."
  );
}
