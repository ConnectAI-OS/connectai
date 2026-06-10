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

/** A connection row exists but is unset; everything else means the capability is present. */
const isPresent = isConnectionPresent;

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
    if (!isPresent(status)) return;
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
