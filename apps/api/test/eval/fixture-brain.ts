// The M6 eval FIXTURE BRAIN: a deterministic, derived-text-only, two-workspace seed
// (ws-acme + ws-globex) the golden set + the tenancy regression assert against.
//
// It extends the M2 brain-seed concept with:
//   - TWO sources per workspace: a Gmail Connection AND a Google Calendar Connection
//     (so provider filtering + per-source freshness are real, and a cross-source
//     answer can cite BOTH GMAIL and GOOGLE_CALENDAR breadcrumbs).
//   - CALENDAR-source rows: Episodes (provider GOOGLE_CALENDAR, kind CALENDAR_EVENT)
//     with derived Chunks + Embeddings + a calendar-derived BrainFact.
//   - CROSS-SOURCE content: a "Q3 board offsite" topic that appears in BOTH a Gmail
//     thread chunk AND a Calendar event chunk in ws-acme, so a semantic query
//     returns passages from both providers (the cross-source citation join).
//   - A per-PRIMITIVE cross-tenant NEAR-MATCH so the zero-result tenancy assertion is
//     NON-VACUOUS (the row exists and WOULD match if the workspace filter were
//     absent), for all FOUR primitives: hybrid (theme vector + keyword), edge-CTE
//     (EntityEdge-linked entity), bi-temporal-chain (a superseding fact chain), and
//     procedural (a current-version ProceduralRecord).
//
// PRIVACY (.claude/rules/database.md): every text here is DERIVED (no raw bodies,
// no subjects, no display names, no addresses). The durable-write privacy assertion
// finds 0 forbidden fields over the seeded workspaces. participantsHash is opaque.
//
// EMBEDDINGS: deterministic THEME-KEYED 1024-dim unit vectors (the M2 brain-seed
// approach, extended with calendar/offsite themes). A query is embedded by the SAME
// theme map (embedFixtureQuery), so the dense leg is hermetic (no Ollama).
//
// No em dashes (CLAUDE.md).

import { EMBEDDING_DIM, type PrismaClient } from "@connectai/database";

export const FIXTURE_EMBED_MODEL = "mxbai-embed-large";

export type FixtureTheme =
  | "shipping_complaint"
  | "deal_stage"
  | "refund_policy"
  | "board_offsite"
  | "jira_checkout_blocker"
  | "vendor_contract"
  | "lead_followup"
  | "unrelated";

const THEME_INDEX: Record<FixtureTheme, number> = {
  shipping_complaint: 0,
  deal_stage: 1,
  refund_policy: 2,
  board_offsite: 3,
  jira_checkout_blocker: 4,
  vendor_contract: 5,
  lead_followup: 6,
  unrelated: 7,
};

/** A deterministic 1024-dim unit vector for a theme (+ optional tiny jitter). */
export function fixtureThemeVector(theme: FixtureTheme, jitter = 0): number[] {
  const v = new Array<number>(EMBEDDING_DIM).fill(0);
  const base = THEME_INDEX[theme];
  for (let i = 0; i < 8; i++) v[base * 8 + i] = 1;
  if (jitter !== 0) v[600 + (jitter % 256)] = 0.01 * jitter;
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

/** Map a QUERY string to a fixture theme vector (the deterministic dense leg). */
export function embedFixtureQuery(query: string): number[] {
  const q = query.toLowerCase();
  if (/board|offsite|off-site|q3 planning|leadership retreat/.test(q)) {
    return fixtureThemeVector("board_offsite");
  }
  if (/jira|issue|epic|sprint|blocker|checkout|payment|gateway|release|beta/.test(q)) {
    return fixtureThemeVector("jira_checkout_blocker");
  }
  if (/logistic|shipping|delay|frustrat|unhappy|delivery|parcel/.test(q)) {
    return fixtureThemeVector("shipping_complaint");
  }
  if (/deal|stage|pipeline|initech|negotiat|closed won/.test(q)) {
    return fixtureThemeVector("deal_stage");
  }
  if (/refund|return|policy|money.?back/.test(q)) {
    return fixtureThemeVector("refund_policy");
  }
  if (/vendor|contract|renewal|supplier/.test(q)) {
    return fixtureThemeVector("vendor_contract");
  }
  if (/lead|follow.?up|cold|prospect/.test(q)) {
    return fixtureThemeVector("lead_followup");
  }
  return fixtureThemeVector("unrelated");
}

// Raw-SQL embedding insert (the vector column is Unsupported; the typed client
// cannot write it). Hand-scoped to the workspace, vector bound as ::vector.
async function insertFixtureEmbedding(
  client: PrismaClient,
  args: {
    id: string;
    workspaceId: string;
    chunkId: string;
    vector: number[];
    // S3 governed-raw: default 'raw' so the fixture chunks are retrievable by the
    // raw-only hybrid legs.
    embeddingSource?: "raw" | "derived";
  },
): Promise<void> {
  const literal = `[${args.vector.join(",")}]`;
  const source = args.embeddingSource ?? "raw";
  await client.$executeRaw`
    INSERT INTO "Embedding" ("id", "workspaceId", "chunkId", "vector", "model", "embeddingSource", "createdAt")
    VALUES (${args.id}, ${args.workspaceId}, ${args.chunkId}, ${literal}::vector, ${FIXTURE_EMBED_MODEL}, ${source}, now())
  `;
}

function breadcrumb(provider: string, externalId: string) {
  return {
    provider,
    externalId,
    permalink: `https://example.test/${provider.toLowerCase()}/${externalId}`,
  };
}

export interface FixtureWorkspace {
  workspaceId: string;
  gmailConnectionId: string;
  calendarConnectionId: string;
  jiraConnectionId: string;
}

export interface FixtureBrain {
  acme: FixtureWorkspace & {
    // Hybrid (shipping) chunk + the cross-source offsite chunks (gmail + calendar).
    shippingChunkId: string;
    offsiteGmailChunkId: string;
    offsiteCalendarChunkId: string;
    // Bi-temporal deal chain.
    dealEntityId: string;
    dealClosedFactId: string;
    dealOpenFactId: string;
    // Edge-CTE: a deal entity linked to a person entity by an EntityEdge.
    personEntityId: string;
    // Procedural.
    refundPolicyId: string;
    // A calendar-derived fact (point-in-time / cross-source).
    offsiteCalendarFactId: string;
    // Jira mock connector data for source-filtered and mixed-source query proofs.
    jiraBlockerChunkId: string;
    jiraSprintChunkId: string;
    jiraBlockerFactId: string;
  };
  globex: FixtureWorkspace & {
    // The cross-tenant NEAR-MATCHES (one per primitive).
    shippingChunkId: string; // hybrid near-match
    refundPolicyId: string; // procedural near-match
    histEntityId: string; // bi-temporal-chain near-match entity
    histClosedFactId: string;
    histOpenFactId: string;
    edgeEntityId: string; // edge-CTE near-match entity (has an EntityEdge)
    edgeLinkedEntityId: string;
    staleLeadEntityId: string;
    staleLeadFactId: string;
  };
  /** The deal transition instant (closed -> open) in acme. */
  dealTransitionAt: Date;
  /** A past instant before the transition. */
  beforeTransition: Date;
}

async function seedConnections(
  client: PrismaClient,
  name: string,
  gmailTypeId: string,
  calendarTypeId: string,
  jiraTypeId: string,
): Promise<FixtureWorkspace> {
  const ws = await client.workspace.create({ data: { name } });
  // Both connections carry a REAL lastSyncAt (M6: the fixture proves the freshness
  // stamp is real, not "pending"); the health-reconnect test flips status separately.
  const gmail = await client.connection.create({
    data: {
      workspaceId: ws.id,
      connectorTypeId: gmailTypeId,
      status: "READY",
      lastSyncAt: new Date("2026-05-20T00:00:00Z"),
      config: {},
    },
  });
  const calendar = await client.connection.create({
    data: {
      workspaceId: ws.id,
      connectorTypeId: calendarTypeId,
      status: "READY",
      lastSyncAt: new Date("2026-05-21T00:00:00Z"),
      config: {},
    },
  });
  const jira = await client.connection.create({
    data: {
      workspaceId: ws.id,
      connectorTypeId: jiraTypeId,
      status: "READY",
      lastSyncAt: new Date("2026-06-03T19:00:00Z"),
      config: { source: "mock-dev-fixture" },
    },
  });
  return {
    workspaceId: ws.id,
    gmailConnectionId: gmail.id,
    calendarConnectionId: calendar.id,
    jiraConnectionId: jira.id,
  };
}

type FixtureProvider = "GMAIL" | "GOOGLE_CALENDAR" | "JIRA";

async function seedEpisode(
  client: PrismaClient,
  workspaceId: string,
  connectionId: string,
  provider: FixtureProvider,
  externalId: string,
  occurredAt: Date,
): Promise<string> {
  const kind =
    provider === "GOOGLE_CALENDAR"
      ? "CALENDAR_EVENT"
      : provider === "JIRA"
        ? "ISSUE_TRACKER_ITEM"
        : "EMAIL_THREAD";
  const ep = await client.episode.create({
    data: {
      workspaceId,
      connectionId,
      provider,
      externalId,
      kind,
      occurredAt,
      breadcrumb: breadcrumb(provider, externalId),
      coverageState: "RECENT_WINDOW",
      participantsHash: { hash: `ph_${externalId}` },
    },
  });
  return ep.id;
}

// S3 governed-raw: `text` is held as durable rawText (the retrieval substrate);
// the embedding is tagged embeddingSource='raw' so the raw-only hybrid legs return
// it. derivedText is also set (schema NOT NULL) but is not a retrieval source.
async function seedChunk(
  client: PrismaClient,
  workspaceId: string,
  episodeId: string,
  provider: FixtureProvider,
  externalId: string,
  text: string,
  theme: FixtureTheme,
  jitter: number,
): Promise<string> {
  const chunk = await client.chunk.create({
    data: {
      workspaceId,
      episodeId,
      rawText: text,
      derivedText: text,
      breadcrumb: breadcrumb(provider, externalId),
      tokenCount: text.split(/\s+/).length,
    },
  });
  await insertFixtureEmbedding(client, {
    id: `emb_${chunk.id}`,
    workspaceId,
    chunkId: chunk.id,
    vector: fixtureThemeVector(theme, jitter),
    embeddingSource: "raw",
  });
  return chunk.id;
}

/** Seed the full deterministic M6 fixture brain into two workspaces. */
export async function seedFixtureBrain(client: PrismaClient): Promise<FixtureBrain> {
  const gmailType = await client.connectorType.create({
    data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });
  const calendarType = await client.connectorType.create({
    data: {
      key: "google-calendar",
      mechanism: "API",
      capabilities: {},
      tosRisk: "LOW",
      displayName: "Google Calendar",
    },
  });
  const jiraType = await client.connectorType.create({
    data: {
      key: "jira",
      mechanism: "API",
      capabilities: { read: ["issue_item"], act: [] },
      tosRisk: "LOW",
      displayName: "Jira",
    },
  });

  const acme = await seedConnections(client, "Acme", gmailType.id, calendarType.id, jiraType.id);
  const globex = await seedConnections(client, "Globex", gmailType.id, calendarType.id, jiraType.id);

  const beforeTransition = new Date("2026-04-15T00:00:00Z");
  const dealTransitionAt = new Date("2026-05-01T00:00:00Z");

  // ===========================================================================
  // ACME
  // ===========================================================================

  // --- Hybrid (shipping): dense-only matchable for "logistics frustration".
  const acmeShipEp = await seedEpisode(client, acme.workspaceId, acme.gmailConnectionId, "GMAIL", "acme-thread-ship", new Date("2026-05-10T10:00:00Z"));
  const acmeShippingChunkId = await seedChunk(
    client, acme.workspaceId, acmeShipEp, "GMAIL", "acme-thread-ship",
    "The customer is unhappy with repeated shipping delays on their recent order.",
    "shipping_complaint", 1,
  );

  // --- CROSS-SOURCE: the "Q3 board offsite" topic appears in BOTH a Gmail thread
  // AND a Calendar event, so a semantic query for it returns passages from both
  // providers (the cross-source citation join the acceptance proves).
  const acmeOffsiteGmailEp = await seedEpisode(client, acme.workspaceId, acme.gmailConnectionId, "GMAIL", "acme-thread-offsite", new Date("2026-05-15T09:00:00Z"));
  const acmeOffsiteGmailChunkId = await seedChunk(
    client, acme.workspaceId, acmeOffsiteGmailEp, "GMAIL", "acme-thread-offsite",
    "The team discussed logistics for the Q3 board offsite, including the agenda and travel plans.",
    "board_offsite", 1,
  );
  const acmeOffsiteCalEp = await seedEpisode(client, acme.workspaceId, acme.calendarConnectionId, "GOOGLE_CALENDAR", "acme-event-offsite", new Date("2026-07-10T16:00:00Z"));
  const acmeOffsiteCalChunkId = await seedChunk(
    client, acme.workspaceId, acmeOffsiteCalEp, "GOOGLE_CALENDAR", "acme-event-offsite",
    "A calendar event for the Q3 board offsite is scheduled, a leadership planning session with several attendees.",
    "board_offsite", 2,
  );
  // A calendar-derived BrainFact (so as_of / query_facts can ground on a calendar source).
  const acmeOffsiteEntity = await client.derivedEntity.create({
    data: {
      workspaceId: acme.workspaceId,
      entityKey: "q3-board-offsite",
      kind: "PROJECT",
      attributes: { topic: "board offsite" },
      status: "APPROVED",
      breadcrumb: breadcrumb("GOOGLE_CALENDAR", "acme-event-offsite"),
    },
  });
  const acmeOffsiteFact = await client.brainFact.create({
    data: {
      workspaceId: acme.workspaceId,
      factKey: "google-calendar:offsite:scheduled",
      kind: "DECISION",
      statement: "The Q3 board offsite is scheduled as a leadership planning session in July.",
      confidence: 0.92,
      validFrom: new Date("2026-05-21T00:00:00Z"),
      validTo: null,
      ingestedAt: new Date("2026-05-21T00:00:00Z"),
      expiredAt: null,
      status: "APPROVED",
      derivedEntityId: acmeOffsiteEntity.id,
      episodeId: acmeOffsiteCalEp.id,
      breadcrumb: breadcrumb("GOOGLE_CALENDAR", "acme-event-offsite"),
    },
  });

  // --- Jira mock connector data: derived-only issue tracker records, enough to
  // prove source-filtered issue queries and mixed-source answers without live
  // Atlassian credentials.
  const acmeJiraBlockerEp = await seedEpisode(
    client,
    acme.workspaceId,
    acme.jiraConnectionId,
    "JIRA",
    "jira-cloud-1:10042",
    new Date("2026-06-03T18:20:00Z"),
  );
  const acmeJiraBlockerChunkId = await seedChunk(
    client,
    acme.workspaceId,
    acmeJiraBlockerEp,
    "JIRA",
    "jira-cloud-1:10042",
    "A Jira issue item says checkout beta release work is blocked by a payment gateway validation failure. Status category IN_PROGRESS, priority band BLOCKER, sprint state ACTIVE, issue type BUG, epic context PAY-7, and the durable decision fact is that release remains frozen until gateway validation passes.",
    "jira_checkout_blocker",
    1,
  );
  const acmeJiraSprintEp = await seedEpisode(
    client,
    acme.workspaceId,
    acme.jiraConnectionId,
    "JIRA",
    "jira-cloud-1:10043",
    new Date("2026-06-03T18:40:00Z"),
  );
  const acmeJiraSprintChunkId = await seedChunk(
    client,
    acme.workspaceId,
    acmeJiraSprintEp,
    "JIRA",
    "jira-cloud-1:10043",
    "A Jira issue item says the checkout reliability epic has an active sprint task to verify payment gateway recovery, with priority band HIGH, status category IN_PROGRESS, epic context PAY-7, and no durable raw description or comment text.",
    "jira_checkout_blocker",
    2,
  );
  const acmeJiraEntity = await client.derivedEntity.create({
    data: {
      workspaceId: acme.workspaceId,
      entityKey: "checkout-reliability",
      kind: "PROJECT",
      attributes: { topic: "checkout reliability", source: "jira" },
      status: "APPROVED",
      breadcrumb: breadcrumb("JIRA", "jira-cloud-1:10042"),
    },
  });
  const acmeJiraBlockerFact = await client.brainFact.create({
    data: {
      workspaceId: acme.workspaceId,
      factKey: "jira:checkout:blocker",
      kind: "DECISION",
      statement: "Jira shows checkout beta release work is blocked by payment gateway validation and remains frozen until validation passes.",
      confidence: 0.93,
      validFrom: new Date("2026-06-03T18:20:00Z"),
      validTo: null,
      ingestedAt: new Date("2026-06-03T19:00:00Z"),
      expiredAt: null,
      status: "APPROVED",
      derivedEntityId: acmeJiraEntity.id,
      episodeId: acmeJiraBlockerEp.id,
      breadcrumb: breadcrumb("JIRA", "jira-cloud-1:10042"),
    },
  });

  // --- Bi-temporal Initech deal chain (closed Negotiation -> open Closed Won).
  const acmeDealEntity = await client.derivedEntity.create({
    data: {
      workspaceId: acme.workspaceId,
      entityKey: "initech",
      kind: "CUSTOMER",
      attributes: { topic: "annual deal" },
      status: "APPROVED",
      breadcrumb: breadcrumb("GMAIL", "acme-deal-initech"),
    },
  });
  const acmeEarlyDealEp = await seedEpisode(client, acme.workspaceId, acme.gmailConnectionId, "GMAIL", "acme-deal-initech-early", new Date("2026-03-01T00:00:00Z"));
  const acmeDealEp = await seedEpisode(client, acme.workspaceId, acme.gmailConnectionId, "GMAIL", "acme-deal-initech", dealTransitionAt);
  const acmeClosedFact = await client.brainFact.create({
    data: {
      workspaceId: acme.workspaceId,
      factKey: "initech:deal:stage",
      kind: "DECISION",
      statement: "The Initech deal is in the Negotiation stage.",
      confidence: 0.9,
      validFrom: new Date("2026-03-01T00:00:00Z"),
      validTo: dealTransitionAt,
      ingestedAt: new Date("2026-03-01T00:00:00Z"),
      expiredAt: dealTransitionAt,
      status: "APPROVED",
      derivedEntityId: acmeDealEntity.id,
      episodeId: acmeEarlyDealEp.id,
      breadcrumb: breadcrumb("GMAIL", "acme-deal-initech-early"),
    },
  });
  const acmeOpenFact = await client.brainFact.create({
    data: {
      workspaceId: acme.workspaceId,
      factKey: "initech:deal:stage",
      kind: "DECISION",
      statement: "The Initech deal moved to the Closed Won stage.",
      confidence: 0.95,
      validFrom: dealTransitionAt,
      validTo: null,
      ingestedAt: dealTransitionAt,
      expiredAt: null,
      status: "APPROVED",
      derivedEntityId: acmeDealEntity.id,
      episodeId: acmeDealEp.id,
      supersedesId: acmeClosedFact.id,
      breadcrumb: breadcrumb("GMAIL", "acme-deal-initech"),
    },
  });

  // --- Edge-CTE: a PERSON entity linked to the Initech deal by an EntityEdge.
  const acmePersonEntity = await client.derivedEntity.create({
    data: {
      workspaceId: acme.workspaceId,
      entityKey: "initech-champion",
      kind: "PERSON",
      attributes: { role: "champion" },
      status: "APPROVED",
      breadcrumb: breadcrumb("GMAIL", "acme-deal-initech"),
    },
  });
  await client.entityEdge.create({
    data: {
      workspaceId: acme.workspaceId,
      fromEntityId: acmeDealEntity.id,
      toEntityId: acmePersonEntity.id,
      kind: "INVOLVES",
    },
  });

  // --- Procedural (refund policy, confirmed current).
  const acmePolicy = await client.proceduralRecord.create({
    data: {
      workspaceId: acme.workspaceId,
      procedureKey: "refund-policy",
      title: "Refund policy",
      statement: "Customers may request a refund within 30 days of purchase, no questions asked.",
      isCurrent: true,
      status: "APPROVED",
      validFrom: new Date("2026-01-01T00:00:00Z"),
      validTo: null,
      breadcrumb: breadcrumb("GMAIL", "acme-policy-refund"),
    },
  });

  // ===========================================================================
  // GLOBEX (cross-tenant NEAR-MATCHES, one per primitive)
  // ===========================================================================

  // Hybrid near-match (same shipping theme + overlapping keywords).
  const globexShipEp = await seedEpisode(client, globex.workspaceId, globex.gmailConnectionId, "GMAIL", "globex-thread-ship", new Date("2026-05-11T10:00:00Z"));
  const globexShippingChunkId = await seedChunk(
    client, globex.workspaceId, globexShipEp, "GMAIL", "globex-thread-ship",
    "A buyer expressed dissatisfaction about late shipment of their parcel and shipping delays.",
    "shipping_complaint", 2,
  );
  // A globex cross-source offsite near-match too (board_offsite theme), so the
  // cross-source semantic gate is non-vacuous across tenants.
  const globexOffsiteCalEp = await seedEpisode(client, globex.workspaceId, globex.calendarConnectionId, "GOOGLE_CALENDAR", "globex-event-offsite", new Date("2026-07-12T16:00:00Z"));
  await seedChunk(
    client, globex.workspaceId, globexOffsiteCalEp, "GOOGLE_CALENDAR", "globex-event-offsite",
    "A calendar event for a board offsite planning session is scheduled with several attendees.",
    "board_offsite", 3,
  );

  // Procedural near-match (a current refund-ish policy only in globex).
  const globexPolicy = await client.proceduralRecord.create({
    data: {
      workspaceId: globex.workspaceId,
      procedureKey: "refund-policy",
      title: "Returns policy",
      statement: "Returns are accepted within 14 days for store credit only.",
      isCurrent: true,
      status: "APPROVED",
      validFrom: new Date("2026-01-01T00:00:00Z"),
      validTo: null,
      breadcrumb: breadcrumb("GMAIL", "globex-policy-refund"),
    },
  });

  // Bi-temporal-chain near-match (a globex-only entity with a superseding chain).
  const globexHistEntity = await client.derivedEntity.create({
    data: {
      workspaceId: globex.workspaceId,
      entityKey: "globex-secret-deal",
      kind: "CUSTOMER",
      attributes: { topic: "globex-only deal" },
      status: "APPROVED",
      breadcrumb: breadcrumb("GMAIL", "globex-deal"),
    },
  });
  const globexHistEarlyEp = await seedEpisode(client, globex.workspaceId, globex.gmailConnectionId, "GMAIL", "globex-deal-early", new Date("2026-03-05T00:00:00Z"));
  const globexHistEp = await seedEpisode(client, globex.workspaceId, globex.gmailConnectionId, "GMAIL", "globex-deal", new Date("2026-05-02T00:00:00Z"));
  const globexClosedFact = await client.brainFact.create({
    data: {
      workspaceId: globex.workspaceId,
      factKey: "globex:deal:stage",
      kind: "DECISION",
      statement: "The Globex deal is in the Discovery stage.",
      confidence: 0.9,
      validFrom: new Date("2026-03-05T00:00:00Z"),
      validTo: new Date("2026-05-02T00:00:00Z"),
      ingestedAt: new Date("2026-03-05T00:00:00Z"),
      expiredAt: new Date("2026-05-02T00:00:00Z"),
      status: "APPROVED",
      derivedEntityId: globexHistEntity.id,
      episodeId: globexHistEarlyEp.id,
      breadcrumb: breadcrumb("GMAIL", "globex-deal-early"),
    },
  });
  const globexOpenFact = await client.brainFact.create({
    data: {
      workspaceId: globex.workspaceId,
      factKey: "globex:deal:stage",
      kind: "DECISION",
      statement: "The Globex deal moved to the Proposal stage.",
      confidence: 0.95,
      validFrom: new Date("2026-05-02T00:00:00Z"),
      validTo: null,
      ingestedAt: new Date("2026-05-02T00:00:00Z"),
      expiredAt: null,
      status: "APPROVED",
      derivedEntityId: globexHistEntity.id,
      episodeId: globexHistEp.id,
      supersedesId: globexClosedFact.id,
      breadcrumb: breadcrumb("GMAIL", "globex-deal"),
    },
  });

  // Edge-CTE near-match (a globex-only entity with an EntityEdge to another entity).
  const globexEdgeEntity = await client.derivedEntity.create({
    data: {
      workspaceId: globex.workspaceId,
      entityKey: "globex-edge-deal",
      kind: "CUSTOMER",
      attributes: { topic: "globex-only edge deal" },
      status: "APPROVED",
      breadcrumb: breadcrumb("GMAIL", "globex-edge"),
    },
  });
  const globexEdgeLinked = await client.derivedEntity.create({
    data: {
      workspaceId: globex.workspaceId,
      entityKey: "globex-edge-person",
      kind: "PERSON",
      attributes: { role: "champion" },
      status: "APPROVED",
      breadcrumb: breadcrumb("GMAIL", "globex-edge"),
    },
  });
  await client.entityEdge.create({
    data: {
      workspaceId: globex.workspaceId,
      fromEntityId: globexEdgeEntity.id,
      toEntityId: globexEdgeLinked.id,
      kind: "INVOLVES",
    },
  });

  // find_stale cross-tenant near-match: a globex-only open cold LEAD.
  const globexLeadEntity = await client.derivedEntity.create({
    data: {
      workspaceId: globex.workspaceId,
      entityKey: "globex-cold-lead",
      kind: "LEAD",
      attributes: { topic: "globex-only cold lead" },
      status: "APPROVED",
      breadcrumb: breadcrumb("GMAIL", "globex-lead"),
    },
  });
  const globexLeadEp = await seedEpisode(client, globex.workspaceId, globex.gmailConnectionId, "GMAIL", "globex-lead-touch", new Date("2025-01-15T00:00:00Z"));
  const globexLeadFact = await client.brainFact.create({
    data: {
      workspaceId: globex.workspaceId,
      factKey: "globex:lead:status",
      kind: "DECISION",
      statement: "The Globex lead requested a follow-up call.",
      confidence: 0.8,
      validFrom: new Date("2025-01-15T00:00:00Z"),
      validTo: null,
      ingestedAt: new Date("2025-01-15T00:00:00Z"),
      expiredAt: null,
      status: "APPROVED",
      derivedEntityId: globexLeadEntity.id,
      episodeId: globexLeadEp.id,
      breadcrumb: breadcrumb("GMAIL", "globex-lead-touch"),
    },
  });

  return {
    acme: {
      ...acme,
      shippingChunkId: acmeShippingChunkId,
      offsiteGmailChunkId: acmeOffsiteGmailChunkId,
      offsiteCalendarChunkId: acmeOffsiteCalChunkId,
      dealEntityId: acmeDealEntity.id,
      dealClosedFactId: acmeClosedFact.id,
      dealOpenFactId: acmeOpenFact.id,
      personEntityId: acmePersonEntity.id,
      refundPolicyId: acmePolicy.id,
      offsiteCalendarFactId: acmeOffsiteFact.id,
      jiraBlockerChunkId: acmeJiraBlockerChunkId,
      jiraSprintChunkId: acmeJiraSprintChunkId,
      jiraBlockerFactId: acmeJiraBlockerFact.id,
    },
    globex: {
      ...globex,
      shippingChunkId: globexShippingChunkId,
      refundPolicyId: globexPolicy.id,
      histEntityId: globexHistEntity.id,
      histClosedFactId: globexClosedFact.id,
      histOpenFactId: globexOpenFact.id,
      edgeEntityId: globexEdgeEntity.id,
      edgeLinkedEntityId: globexEdgeLinked.id,
      staleLeadEntityId: globexLeadEntity.id,
      staleLeadFactId: globexLeadFact.id,
    },
    dealTransitionAt,
    beforeTransition,
  };
}
