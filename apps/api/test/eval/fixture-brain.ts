// The M6 eval FIXTURE BRAIN: a deterministic, derived-text-only, two-workspace seed
// (ws-acme + ws-globex) the golden set + the tenancy regression assert against.
//
// It extends the M2 brain-seed concept with:
//   - THREE sources per workspace: Gmail, Google Calendar, and GitHub
//     (so provider filtering + per-source freshness are real, and a cross-source
//     answer can cite GMAIL, GOOGLE_CALENDAR, and GITHUB breadcrumbs).
//     answer can cite BOTH GMAIL and GOOGLE_CALENDAR breadcrumbs).
//   - An Intercom Connection with one derived support-ticket Episode/Chunk, so
//     connector PRs can prove support.ticket data is queryable without live
//     provider credentials.
//   - ATTIO-source rows: an Attio CRM record episode with derived pipeline context
//     only, so connector query proofs can exercise ATTIO source filtering.
//   - CALENDAR-source rows: Episodes (provider GOOGLE_CALENDAR, kind CALENDAR_EVENT)
//     with derived Chunks + Embeddings + a calendar-derived BrainFact.
//   - GITHUB-source rows: Episodes (provider GITHUB, kind ISSUE_TRACKER_ITEM)
//     with derived issue-tracker signal Chunks.
//   - CROSS-SOURCE content: a "Q3 board offsite" topic that appears in a Gmail
//     thread chunk, a Calendar event chunk, and a GitHub issue chunk in ws-acme, so a
//     semantic query returns passages from all three providers.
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

import { EMBEDDING_DIM, type PrismaClient } from '@connectai/database';

export const FIXTURE_EMBED_MODEL = 'mxbai-embed-large';

export type FixtureTheme =
  | "shipping_complaint"
  | "deal_stage"
  | "refund_policy"
  | "board_offsite"
  | "github_issue_signal"
  | "jira_checkout_blocker"
  | "attio_pipeline"
  | "vendor_contract"
  | "lead_followup"
  | "support_ticket"
  | "cashflow_signal"
  | "revenue_health"
  | "unrelated";

const THEME_INDEX: Record<FixtureTheme, number> = {
  shipping_complaint: 0,
  deal_stage: 1,
  refund_policy: 2,
  board_offsite: 3,
  github_issue_signal: 4,
  vendor_contract: 5,
  lead_followup: 6,
  support_ticket: 7,
  cashflow_signal: 8,
  jira_checkout_blocker: 9,
  revenue_health: 10,
  attio_pipeline: 11,
  unrelated: 12,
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

function combinedFixtureThemeVector(themes: readonly FixtureTheme[]): number[] {
  const v = new Array<number>(EMBEDDING_DIM).fill(0);
  for (const theme of themes) {
    const base = THEME_INDEX[theme];
    for (let i = 0; i < 8; i++) v[base * 8 + i] = 1;
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

/** Map a QUERY string to a fixture theme vector (the deterministic dense leg). */
export function embedFixtureQuery(query: string): number[] {
  const q = query.toLowerCase();
  if (
    /stripe|revenue|payment|invoice|churn|ltv|mrr|failed/.test(q) &&
    /board|offsite|off-site|q3 planning|leadership retreat/.test(q)
  ) {
    return combinedFixtureThemeVector(['revenue_health', 'board_offsite']);
  }
  if (/board|offsite|off-site|q3 planning|leadership retreat/.test(q)) {
    return fixtureThemeVector('board_offsite');
  }
  if (/github|issue|pull request|review load|tracker/.test(q)) {
    return fixtureThemeVector("github_issue_signal");
  }
  if (/jira|issue|epic|sprint|blocker|checkout|payment|gateway|release|beta/.test(q)) {
    return fixtureThemeVector("jira_checkout_blocker");
  }
  if (/attio|crm|pipeline|opportunity|stage|relationship|list membership/.test(q)) {
    return fixtureThemeVector("attio_pipeline");
  }
  if (/logistic|shipping|delay|frustrat|unhappy|delivery|parcel/.test(q)) {
    return fixtureThemeVector('shipping_complaint');
  }
  if (/deal|stage|pipeline|initech|negotiat|closed won/.test(q)) {
    return fixtureThemeVector('deal_stage');
  }
  if (/refund|return|policy|money.?back/.test(q)) {
    return fixtureThemeVector('refund_policy');
  }
  if (/vendor|contract|renewal|supplier/.test(q)) {
    return fixtureThemeVector('vendor_contract');
  }
  if (/lead|follow.?up|cold|prospect/.test(q)) {
    return fixtureThemeVector('lead_followup');
  }
  if (/support|ticket|billing|export|date.?filter|intercom/.test(q)) {
    return fixtureThemeVector("support_ticket");
  }
  if (/quickbooks|invoice|bill|payment|cash|cashflow|cash flow|accounts receivable|accounts payable|\bar\b|\bap\b|runway/.test(q)) {
    return fixtureThemeVector("cashflow_signal");
  }
  if (/stripe|revenue|churn|ltv|mrr|failed/.test(q)) {
    return fixtureThemeVector("revenue_health");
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
  githubConnectionId: string;
  intercomConnectionId: string;
  jiraConnectionId: string;
  stripeConnectionId: string;
  attioConnectionId: string;
}

export interface FixtureBrain {
  acme: FixtureWorkspace & {
    quickBooksConnectionId: string;
    // Hybrid (shipping) chunk + the cross-source offsite chunks (gmail + calendar).
    shippingChunkId: string;
    offsiteGmailChunkId: string;
    offsiteCalendarChunkId: string;
    offsiteGitHubChunkId: string;
    intercomTicketChunkId: string;
    // QuickBooks Online mock accounting records for local query proof.
    quickBooksInvoiceChunkId: string;
    quickBooksBillChunkId: string;
    quickBooksCashFactId: string;
    attioCrmChunkId: string;
    attioDealFactId: string;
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
    stripeRevenueChunkId: string;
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
  githubTypeId: string,
  intercomTypeId: string,
  jiraTypeId: string,
  stripeTypeId: string,
  attioTypeId: string,
): Promise<FixtureWorkspace> {
  const ws = await client.workspace.create({ data: { name } });
  // Both connections carry a REAL lastSyncAt (M6: the fixture proves the freshness
  // stamp is real, not "pending"); the health-reconnect test flips status separately.
  const gmail = await client.connection.create({
    data: {
      workspaceId: ws.id,
      connectorTypeId: gmailTypeId,
      status: 'READY',
      lastSyncAt: new Date('2026-05-20T00:00:00Z'),
      config: {},
    },
  });
  const calendar = await client.connection.create({
    data: {
      workspaceId: ws.id,
      connectorTypeId: calendarTypeId,
      status: 'READY',
      lastSyncAt: new Date('2026-05-21T00:00:00Z'),
      config: {},
    },
  });
  const github = await client.connection.create({
    data: {
      workspaceId: ws.id,
      connectorTypeId: githubTypeId,
      status: "READY",
      lastSyncAt: new Date("2026-05-22T00:00:00Z"),
      config: {},
    },
  });
  const intercom = await client.connection.create({
    data: {
      workspaceId: ws.id,
      connectorTypeId: intercomTypeId,
      status: "READY",
      lastSyncAt: new Date("2026-05-22T00:00:00Z"),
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
  const stripe = await client.connection.create({
    data: {
      workspaceId: ws.id,
      connectorTypeId: stripeTypeId,
      status: "READY",
      lastSyncAt: new Date("2026-06-02T00:00:00Z"),
      config: {},
    },
  });
  const attio = await client.connection.create({
    data: {
      workspaceId: ws.id,
      connectorTypeId: attioTypeId,
      status: "READY",
      lastSyncAt: new Date("2026-06-02T00:00:00Z"),
      config: {},
    },
  });
  return {
    workspaceId: ws.id,
    gmailConnectionId: gmail.id,
    calendarConnectionId: calendar.id,
    githubConnectionId: github.id,
    intercomConnectionId: intercom.id,
    jiraConnectionId: jira.id,
    stripeConnectionId: stripe.id,
    attioConnectionId: attio.id,
  };
}

type FixtureProvider =
  | "GMAIL"
  | "GOOGLE_CALENDAR"
  | "GITHUB"
  | "INTERCOM"
  | "QUICKBOOKS_ONLINE"
  | "JIRA"
  | "STRIPE"
  | "ATTIO";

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
      : provider === "GITHUB" || provider === "JIRA"
        ? "ISSUE_TRACKER_ITEM"
        : provider === "QUICKBOOKS_ONLINE" || provider === "STRIPE"
          ? "PAYMENT"
          : provider === "INTERCOM"
            ? "SUPPORT_TICKET"
            : provider === "ATTIO"
              ? "CRM_RECORD"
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
      coverageState: 'RECENT_WINDOW',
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
  // GOVERNED-RAW (database rules section 2): exact monetary figures may live in rawText (the durable
  // retrieval substrate) but NOT in the derived layer. When a chunk's raw carries exact figures, pass a
  // class-bucketed derivedText so the derived field mirrors the connector's class-bucketed output.
  derivedText: string = text,
): Promise<string> {
  const chunk = await client.chunk.create({
    data: {
      workspaceId,
      episodeId,
      rawText: text,
      derivedText,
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
    data: {
      key: 'gmail',
      mechanism: 'API',
      capabilities: {},
      tosRisk: 'LOW',
      displayName: 'Gmail',
    },
  });
  const calendarType = await client.connectorType.create({
    data: {
      key: 'google-calendar',
      mechanism: 'API',
      capabilities: {},
      tosRisk: 'LOW',
      displayName: 'Google Calendar',
    },
  });
  const stripeType = await client.connectorType.create({
    data: {
      key: 'stripe',
      mechanism: 'API',
      capabilities: {},
      tosRisk: 'LOW',
      displayName: 'Stripe',
    },
  });
  const githubType = await client.connectorType.create({
    data: {
      key: "github",
      mechanism: "API",
      capabilities: {},
      tosRisk: "LOW",
      displayName: "GitHub",
    },
  });
  const attioType = await client.connectorType.create({
    data: {
      key: "attio",
      mechanism: "API",
      capabilities: {},
      tosRisk: "LOW",
      displayName: "Attio",
    },
  });

  const intercomType = await client.connectorType.create({
    data: {
      key: "intercom",
      mechanism: "API",
      capabilities: {},
      tosRisk: "LOW",
      displayName: "Intercom",
    },
  });

  const quickBooksType = await client.connectorType.create({
    data: {
      key: "quickbooks_online",
      mechanism: "API",
      capabilities: { read: ["payment"], act: [] },
      tosRisk: "LOW",
      displayName: "QuickBooks Online",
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

  const acme = await seedConnections(client, "Acme", gmailType.id, calendarType.id, githubType.id, intercomType.id, jiraType.id, stripeType.id, attioType.id);
  const globex = await seedConnections(client, "Globex", gmailType.id, calendarType.id, githubType.id, intercomType.id, jiraType.id, stripeType.id, attioType.id);
  const acmeQuickBooks = await client.connection.create({
    data: {
      workspaceId: acme.workspaceId,
      connectorTypeId: quickBooksType.id,
      status: "READY",
      lastSyncAt: new Date("2026-05-22T00:00:00Z"),
      config: {},
    },
  });

  const beforeTransition = new Date('2026-04-15T00:00:00Z');
  const dealTransitionAt = new Date('2026-05-01T00:00:00Z');

  // ===========================================================================
  // ACME
  // ===========================================================================

  // --- Hybrid (shipping): dense-only matchable for "logistics frustration".
  const acmeShipEp = await seedEpisode(
    client,
    acme.workspaceId,
    acme.gmailConnectionId,
    'GMAIL',
    'acme-thread-ship',
    new Date('2026-05-10T10:00:00Z'),
  );
  const acmeShippingChunkId = await seedChunk(
    client,
    acme.workspaceId,
    acmeShipEp,
    'GMAIL',
    'acme-thread-ship',
    'The customer is unhappy with repeated shipping delays on their recent order.',
    'shipping_complaint',
    1,
  );

  // --- CROSS-SOURCE: the "Q3 board offsite" topic appears in Gmail, Calendar,
  // and GitHub, so a semantic query returns passages from all three providers.
  const acmeOffsiteGmailEp = await seedEpisode(client, acme.workspaceId, acme.gmailConnectionId, "GMAIL", "acme-thread-offsite", new Date("2026-05-15T09:00:00Z"));
  const acmeOffsiteGmailChunkId = await seedChunk(
    client, acme.workspaceId, acmeOffsiteGmailEp, "GMAIL", "acme-thread-offsite",
    "The team discussed logistics for the Q3 board offsite, including the agenda and travel plans.",
    "board_offsite", 1,
  );
  const acmeOffsiteCalEp = await seedEpisode(client, acme.workspaceId, acme.calendarConnectionId, "GOOGLE_CALENDAR", "acme-event-offsite", new Date("2026-07-10T16:00:00Z"));
  const acmeOffsiteCalChunkId = await seedChunk(
    client,
    acme.workspaceId,
    acmeOffsiteCalEp,
    'GOOGLE_CALENDAR',
    'acme-event-offsite',
    'A calendar event for the Q3 board offsite is scheduled, a leadership planning session with several attendees.',
    'board_offsite',
    2,
  );
  const acmeOffsiteGitHubEp = await seedEpisode(client, acme.workspaceId, acme.githubConnectionId, "GITHUB", "acme-github-offsite-issue", new Date("2026-05-22T12:00:00Z"));
  const acmeOffsiteGitHubChunkId = await seedChunk(
    client, acme.workspaceId, acmeOffsiteGitHubEp, "GITHUB", "acme-github-offsite-issue",
    "GitHub issue tracker signal: the Q3 board offsite planning item is open with active review load and medium priority.",
    "board_offsite", 3,
  );
  const acmeIntercomEp = await seedEpisode(
    client,
    acme.workspaceId,
    acme.intercomConnectionId,
    "INTERCOM",
    "ic-ticket-billing-export-2026-06-04",
    new Date("2026-06-04T11:30:00Z"),
  );
  const acmeIntercomTicketChunkId = await seedChunk(
    client, acme.workspaceId, acmeIntercomEp, "INTERCOM", "ic-ticket-billing-export-2026-06-04",
    "An Intercom support ticket says billing export is blocked for date-filtered invoices and needs a support follow-up. The durable support signal says the product gap is date-filter export reliability, the pain is finance reporting delay, and the resolution is escalation to support operations.",
    "support_ticket", 1,
  );
  // A calendar-derived BrainFact (so as_of / query_facts can ground on a calendar source).
  const acmeOffsiteEntity = await client.derivedEntity.create({
    data: {
      workspaceId: acme.workspaceId,
      entityKey: 'q3-board-offsite',
      kind: 'PROJECT',
      attributes: { topic: 'board offsite' },
      status: 'APPROVED',
      breadcrumb: breadcrumb('GOOGLE_CALENDAR', 'acme-event-offsite'),
    },
  });
  const acmeOffsiteFact = await client.brainFact.create({
    data: {
      workspaceId: acme.workspaceId,
      factKey: 'google-calendar:offsite:scheduled',
      kind: 'DECISION',
      statement: 'The Q3 board offsite is scheduled as a leadership planning session in July.',
      confidence: 0.92,
      validFrom: new Date('2026-05-21T00:00:00Z'),
      validTo: null,
      ingestedAt: new Date('2026-05-21T00:00:00Z'),
      expiredAt: null,
      status: 'APPROVED',
      derivedEntityId: acmeOffsiteEntity.id,
      episodeId: acmeOffsiteCalEp.id,
      breadcrumb: breadcrumb('GOOGLE_CALENDAR', 'acme-event-offsite'),
    },
  });

  // --- QuickBooks Online mock accounting signal. GOVERNED-RAW (database rules section 2): exact
  // figures live in the rawText chunk substrate (allowed durable raw); the derived layer (chunk
  // derivedText + BrainFact.statement) carries only the amount CLASS, mirroring the connector's
  // class-bucketed derived line. These rows deliberately omit customer/vendor names, emails,
  // addresses, memo text, line descriptions, tax ids, and payment instruments.
  const acmeQuickBooksInvoiceEp = await seedEpisode(
    client,
    acme.workspaceId,
    acmeQuickBooks.id,
    "QUICKBOOKS_ONLINE",
    "Invoice:9001",
    new Date("2026-05-15T00:00:00Z"),
  );
  const acmeQuickBooksInvoiceChunkId = await seedChunk(
    client,
    acme.workspaceId,
    acmeQuickBooksInvoiceEp,
    "QUICKBOOKS_ONLINE",
    "Invoice:9001",
    // rawText: the durable retrieval substrate may carry the exact figures (governed-raw, section 2).
    "QuickBooks Online invoice signal: open accounts receivable is 1200.50 USD with 450.25 USD outstanding on 2026-05-15.",
    "cashflow_signal",
    1,
    // derivedText: class-bucketed, mirroring the connector's class-bucketed derived line (no exact figure).
    "QuickBooks Online invoice signal: a large open accounts receivable (USD) with a standard open balance (USD) outstanding on 2026-05-15.",
  );
  const acmeQuickBooksBillEp = await seedEpisode(
    client,
    acme.workspaceId,
    acmeQuickBooks.id,
    "QUICKBOOKS_ONLINE",
    "BillPayment:9002",
    new Date("2026-05-18T00:00:00Z"),
  );
  const acmeQuickBooksBillChunkId = await seedChunk(
    client,
    acme.workspaceId,
    acmeQuickBooksBillEp,
    "QUICKBOOKS_ONLINE",
    "BillPayment:9002",
    // rawText: durable substrate may carry the exact figure (governed-raw, section 2).
    "QuickBooks Online bill payment signal: accounts payable cash outflow of 300.00 USD is marked paid on 2026-05-18.",
    "cashflow_signal",
    2,
    // derivedText: class-bucketed (no exact figure).
    "QuickBooks Online bill payment signal: a standard accounts payable cash outflow (USD) is marked paid on 2026-05-18.",
  );
  const acmeQuickBooksEntity = await client.derivedEntity.create({
    data: {
      workspaceId: acme.workspaceId,
      entityKey: "quickbooks-cash-signals",
      kind: "INVOICE",
      attributes: { topic: "derived cash signals" },
      status: "APPROVED",
      breadcrumb: breadcrumb("QUICKBOOKS_ONLINE", "Invoice:9001"),
    },
  });
  const acmeQuickBooksCashFact = await client.brainFact.create({
    data: {
      workspaceId: acme.workspaceId,
      factKey: "quickbooks:cash:may-signal",
      kind: "CONTEXT",
      // GOVERNED-RAW (database rules section 2): BrainFact.statement is a derived field; it carries the
      // amount CLASS, never the exact figure (which lives only on the rawText chunk / numeric fields).
      statement:
        "QuickBooks Online shows a standard open accounts receivable (USD) and a standard paid cash outflow (USD) in May.",
      confidence: 0.92,
      validFrom: new Date("2026-05-22T00:00:00Z"),
      validTo: null,
      ingestedAt: new Date("2026-05-22T00:00:00Z"),
      expiredAt: null,
      status: "APPROVED",
      derivedEntityId: acmeQuickBooksEntity.id,
      episodeId: acmeQuickBooksInvoiceEp.id,
      breadcrumb: breadcrumb("QUICKBOOKS_ONLINE", "Invoice:9001"),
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

  // --- Stripe revenue signal: derived-only payment status, no raw customer or invoice text.
  const acmeStripeEp = await seedEpisode(
    client,
    acme.workspaceId,
    acme.stripeConnectionId,
    "STRIPE",
    "stripe-invoice-retention-risk",
    new Date("2026-06-02T12:00:00Z"),
  );
  const acmeStripeRevenueChunkId = await seedChunk(
    client,
    acme.workspaceId,
    acmeStripeEp,
    "STRIPE",
    "stripe-invoice-retention-risk",
    "Stripe payment signal says a recurring invoice is past due, amount class enterprise, currency USD, failure signal failed payment, churn signal at risk, and LTV signal high.",
    "revenue_health",
    1,
  );

  // --- ATTIO CRM record: derived-only pipeline context. No CRM names, emails,
  // phone numbers, addresses, notes, or raw record values are stored.
  const acmeAttioEp = await seedEpisode(
    client,
    acme.workspaceId,
    acme.attioConnectionId,
    "ATTIO",
    "deals:attio-demo-opportunity",
    new Date("2026-05-22T10:00:00Z"),
  );
  const acmeAttioChunkId = await seedChunk(
    client,
    acme.workspaceId,
    acmeAttioEp,
    "ATTIO",
    "deals:attio-demo-opportunity",
    "Attio CRM record shows an active pipeline opportunity with two relationship references, one list membership, and recent stage activity.",
    "attio_pipeline",
    1,
  );
  const acmeAttioEntity = await client.derivedEntity.create({
    data: {
      workspaceId: acme.workspaceId,
      entityKey: "attio-crm-opportunity",
      kind: "DEAL",
      attributes: { topic: "attio crm pipeline" },
      status: "APPROVED",
      breadcrumb: breadcrumb("ATTIO", "deals:attio-demo-opportunity"),
    },
  });
  const acmeAttioFact = await client.brainFact.create({
    data: {
      workspaceId: acme.workspaceId,
      factKey: "attio:crm:stage",
      kind: "DECISION",
      statement: "The Attio CRM opportunity is active with relationship context and recent stage activity.",
      confidence: 0.9,
      validFrom: new Date("2026-05-22T10:00:00Z"),
      validTo: null,
      ingestedAt: new Date("2026-05-22T10:00:00Z"),
      expiredAt: null,
      status: "APPROVED",
      derivedEntityId: acmeAttioEntity.id,
      episodeId: acmeAttioEp.id,
      breadcrumb: breadcrumb("ATTIO", "deals:attio-demo-opportunity"),
    },
  });

  // --- Bi-temporal Initech deal chain (closed Negotiation -> open Closed Won).
  const acmeDealEntity = await client.derivedEntity.create({
    data: {
      workspaceId: acme.workspaceId,
      entityKey: 'initech',
      kind: 'CUSTOMER',
      attributes: { topic: 'annual deal' },
      status: 'APPROVED',
      breadcrumb: breadcrumb('GMAIL', 'acme-deal-initech'),
    },
  });
  const acmeEarlyDealEp = await seedEpisode(
    client,
    acme.workspaceId,
    acme.gmailConnectionId,
    'GMAIL',
    'acme-deal-initech-early',
    new Date('2026-03-01T00:00:00Z'),
  );
  const acmeDealEp = await seedEpisode(
    client,
    acme.workspaceId,
    acme.gmailConnectionId,
    'GMAIL',
    'acme-deal-initech',
    dealTransitionAt,
  );
  const acmeClosedFact = await client.brainFact.create({
    data: {
      workspaceId: acme.workspaceId,
      factKey: 'initech:deal:stage',
      kind: 'DECISION',
      statement: 'The Initech deal is in the Negotiation stage.',
      confidence: 0.9,
      validFrom: new Date('2026-03-01T00:00:00Z'),
      validTo: dealTransitionAt,
      ingestedAt: new Date('2026-03-01T00:00:00Z'),
      expiredAt: dealTransitionAt,
      status: 'APPROVED',
      derivedEntityId: acmeDealEntity.id,
      episodeId: acmeEarlyDealEp.id,
      breadcrumb: breadcrumb('GMAIL', 'acme-deal-initech-early'),
    },
  });
  const acmeOpenFact = await client.brainFact.create({
    data: {
      workspaceId: acme.workspaceId,
      factKey: 'initech:deal:stage',
      kind: 'DECISION',
      statement: 'The Initech deal moved to the Closed Won stage.',
      confidence: 0.95,
      validFrom: dealTransitionAt,
      validTo: null,
      ingestedAt: dealTransitionAt,
      expiredAt: null,
      status: 'APPROVED',
      derivedEntityId: acmeDealEntity.id,
      episodeId: acmeDealEp.id,
      supersedesId: acmeClosedFact.id,
      breadcrumb: breadcrumb('GMAIL', 'acme-deal-initech'),
    },
  });

  // --- Edge-CTE: a PERSON entity linked to the Initech deal by an EntityEdge.
  const acmePersonEntity = await client.derivedEntity.create({
    data: {
      workspaceId: acme.workspaceId,
      entityKey: 'initech-champion',
      kind: 'PERSON',
      attributes: { role: 'champion' },
      status: 'APPROVED',
      breadcrumb: breadcrumb('GMAIL', 'acme-deal-initech'),
    },
  });
  await client.entityEdge.create({
    data: {
      workspaceId: acme.workspaceId,
      fromEntityId: acmeDealEntity.id,
      toEntityId: acmePersonEntity.id,
      kind: 'INVOLVES',
    },
  });

  // --- Procedural (refund policy, confirmed current).
  const acmePolicy = await client.proceduralRecord.create({
    data: {
      workspaceId: acme.workspaceId,
      procedureKey: 'refund-policy',
      title: 'Refund policy',
      statement: 'Customers may request a refund within 30 days of purchase, no questions asked.',
      isCurrent: true,
      status: 'APPROVED',
      validFrom: new Date('2026-01-01T00:00:00Z'),
      validTo: null,
      breadcrumb: breadcrumb('GMAIL', 'acme-policy-refund'),
    },
  });

  // ===========================================================================
  // GLOBEX (cross-tenant NEAR-MATCHES, one per primitive)
  // ===========================================================================

  // Hybrid near-match (same shipping theme + overlapping keywords).
  const globexShipEp = await seedEpisode(
    client,
    globex.workspaceId,
    globex.gmailConnectionId,
    'GMAIL',
    'globex-thread-ship',
    new Date('2026-05-11T10:00:00Z'),
  );
  const globexShippingChunkId = await seedChunk(
    client,
    globex.workspaceId,
    globexShipEp,
    'GMAIL',
    'globex-thread-ship',
    'A buyer expressed dissatisfaction about late shipment of their parcel and shipping delays.',
    'shipping_complaint',
    2,
  );
  // A globex offsite near-match too (board_offsite theme), so the cross-source
  // semantic gate is non-vacuous across tenants.
  const globexOffsiteCalEp = await seedEpisode(client, globex.workspaceId, globex.calendarConnectionId, "GOOGLE_CALENDAR", "globex-event-offsite", new Date("2026-07-12T16:00:00Z"));
  // A globex cross-source offsite near-match too (board_offsite theme), so the
  // cross-source semantic gate is non-vacuous across tenants.
  const globexOffsiteCalEp = await seedEpisode(
    client,
    globex.workspaceId,
    globex.calendarConnectionId,
    'GOOGLE_CALENDAR',
    'globex-event-offsite',
    new Date('2026-07-12T16:00:00Z'),
  );
  await seedChunk(
    client,
    globex.workspaceId,
    globexOffsiteCalEp,
    'GOOGLE_CALENDAR',
    'globex-event-offsite',
    'A calendar event for a board offsite planning session is scheduled with several attendees.',
    'board_offsite',
    3,
  );
  const globexOffsiteGitHubEp = await seedEpisode(client, globex.workspaceId, globex.githubConnectionId, "GITHUB", "globex-github-offsite-issue", new Date("2026-07-13T16:00:00Z"));
  await seedChunk(
    client, globex.workspaceId, globexOffsiteGitHubEp, "GITHUB", "globex-github-offsite-issue",
    "GitHub issue tracker signal: a board offsite planning item is open with active review load.",
    "board_offsite", 4,
  );

  // Procedural near-match (a current refund-ish policy only in globex).
  const globexPolicy = await client.proceduralRecord.create({
    data: {
      workspaceId: globex.workspaceId,
      procedureKey: 'refund-policy',
      title: 'Returns policy',
      statement: 'Returns are accepted within 14 days for store credit only.',
      isCurrent: true,
      status: 'APPROVED',
      validFrom: new Date('2026-01-01T00:00:00Z'),
      validTo: null,
      breadcrumb: breadcrumb('GMAIL', 'globex-policy-refund'),
    },
  });

  // Bi-temporal-chain near-match (a globex-only entity with a superseding chain).
  const globexHistEntity = await client.derivedEntity.create({
    data: {
      workspaceId: globex.workspaceId,
      entityKey: 'globex-secret-deal',
      kind: 'CUSTOMER',
      attributes: { topic: 'globex-only deal' },
      status: 'APPROVED',
      breadcrumb: breadcrumb('GMAIL', 'globex-deal'),
    },
  });
  const globexHistEarlyEp = await seedEpisode(
    client,
    globex.workspaceId,
    globex.gmailConnectionId,
    'GMAIL',
    'globex-deal-early',
    new Date('2026-03-05T00:00:00Z'),
  );
  const globexHistEp = await seedEpisode(
    client,
    globex.workspaceId,
    globex.gmailConnectionId,
    'GMAIL',
    'globex-deal',
    new Date('2026-05-02T00:00:00Z'),
  );
  const globexClosedFact = await client.brainFact.create({
    data: {
      workspaceId: globex.workspaceId,
      factKey: 'globex:deal:stage',
      kind: 'DECISION',
      statement: 'The Globex deal is in the Discovery stage.',
      confidence: 0.9,
      validFrom: new Date('2026-03-05T00:00:00Z'),
      validTo: new Date('2026-05-02T00:00:00Z'),
      ingestedAt: new Date('2026-03-05T00:00:00Z'),
      expiredAt: new Date('2026-05-02T00:00:00Z'),
      status: 'APPROVED',
      derivedEntityId: globexHistEntity.id,
      episodeId: globexHistEarlyEp.id,
      breadcrumb: breadcrumb('GMAIL', 'globex-deal-early'),
    },
  });
  const globexOpenFact = await client.brainFact.create({
    data: {
      workspaceId: globex.workspaceId,
      factKey: 'globex:deal:stage',
      kind: 'DECISION',
      statement: 'The Globex deal moved to the Proposal stage.',
      confidence: 0.95,
      validFrom: new Date('2026-05-02T00:00:00Z'),
      validTo: null,
      ingestedAt: new Date('2026-05-02T00:00:00Z'),
      expiredAt: null,
      status: 'APPROVED',
      derivedEntityId: globexHistEntity.id,
      episodeId: globexHistEp.id,
      supersedesId: globexClosedFact.id,
      breadcrumb: breadcrumb('GMAIL', 'globex-deal'),
    },
  });

  // Edge-CTE near-match (a globex-only entity with an EntityEdge to another entity).
  const globexEdgeEntity = await client.derivedEntity.create({
    data: {
      workspaceId: globex.workspaceId,
      entityKey: 'globex-edge-deal',
      kind: 'CUSTOMER',
      attributes: { topic: 'globex-only edge deal' },
      status: 'APPROVED',
      breadcrumb: breadcrumb('GMAIL', 'globex-edge'),
    },
  });
  const globexEdgeLinked = await client.derivedEntity.create({
    data: {
      workspaceId: globex.workspaceId,
      entityKey: 'globex-edge-person',
      kind: 'PERSON',
      attributes: { role: 'champion' },
      status: 'APPROVED',
      breadcrumb: breadcrumb('GMAIL', 'globex-edge'),
    },
  });
  await client.entityEdge.create({
    data: {
      workspaceId: globex.workspaceId,
      fromEntityId: globexEdgeEntity.id,
      toEntityId: globexEdgeLinked.id,
      kind: 'INVOLVES',
    },
  });

  // find_stale cross-tenant near-match: a globex-only open cold LEAD.
  const globexLeadEntity = await client.derivedEntity.create({
    data: {
      workspaceId: globex.workspaceId,
      entityKey: 'globex-cold-lead',
      kind: 'LEAD',
      attributes: { topic: 'globex-only cold lead' },
      status: 'APPROVED',
      breadcrumb: breadcrumb('GMAIL', 'globex-lead'),
    },
  });
  const globexLeadEp = await seedEpisode(
    client,
    globex.workspaceId,
    globex.gmailConnectionId,
    'GMAIL',
    'globex-lead-touch',
    new Date('2025-01-15T00:00:00Z'),
  );
  const globexLeadFact = await client.brainFact.create({
    data: {
      workspaceId: globex.workspaceId,
      factKey: 'globex:lead:status',
      kind: 'DECISION',
      statement: 'The Globex lead requested a follow-up call.',
      confidence: 0.8,
      validFrom: new Date('2025-01-15T00:00:00Z'),
      validTo: null,
      ingestedAt: new Date('2025-01-15T00:00:00Z'),
      expiredAt: null,
      status: 'APPROVED',
      derivedEntityId: globexLeadEntity.id,
      episodeId: globexLeadEp.id,
      breadcrumb: breadcrumb('GMAIL', 'globex-lead-touch'),
    },
  });

  return {
    acme: {
      ...acme,
      quickBooksConnectionId: acmeQuickBooks.id,
      shippingChunkId: acmeShippingChunkId,
      offsiteGmailChunkId: acmeOffsiteGmailChunkId,
      offsiteCalendarChunkId: acmeOffsiteCalChunkId,
      offsiteGitHubChunkId: acmeOffsiteGitHubChunkId,
      intercomTicketChunkId: acmeIntercomTicketChunkId,
      quickBooksInvoiceChunkId: acmeQuickBooksInvoiceChunkId,
      quickBooksBillChunkId: acmeQuickBooksBillChunkId,
      quickBooksCashFactId: acmeQuickBooksCashFact.id,
      attioCrmChunkId: acmeAttioChunkId,
      attioDealFactId: acmeAttioFact.id,
      dealEntityId: acmeDealEntity.id,
      dealClosedFactId: acmeClosedFact.id,
      dealOpenFactId: acmeOpenFact.id,
      personEntityId: acmePersonEntity.id,
      refundPolicyId: acmePolicy.id,
      offsiteCalendarFactId: acmeOffsiteFact.id,
      jiraBlockerChunkId: acmeJiraBlockerChunkId,
      jiraSprintChunkId: acmeJiraSprintChunkId,
      jiraBlockerFactId: acmeJiraBlockerFact.id,
      stripeRevenueChunkId: acmeStripeRevenueChunkId,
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
