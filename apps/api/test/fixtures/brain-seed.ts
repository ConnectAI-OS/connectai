// The deterministic brain seed fixture (M2 acceptance; S3 governed-raw migration).
//
// GOVERNED-RAW (S3, 2026-06-05): retrieval is RAW-ONLY. Every retrievable chunk
// is seeded with `rawText` populated AND an `embeddingSource='raw'` embedding, so
// hybridSearch (which now queries Chunk.rawText + embeddingSource='raw') returns
// it. The fixture chunk strings here are short, governed raw-shaped bodies (no
// forbidden names/addresses), held durably as the retrieval substrate. derivedText
// is still set (the schema requires it, NOT NULL) but is NOT a retrieval source.
//
// Seeds two workspaces (ws-acme, ws-globex) with DISJOINT, known rows (no
// forbidden fields), each carrying a breadcrumb, so the acceptance asserts against
// a fixed target without depending on a live M1 ingest:
//
//  - A Chunk+Embedding in ws-acme whose derivedText is about "the customer is
//    unhappy with shipping delays" but shares NO keyword with the test query
//    "logistics frustration" (proves DENSE retrieval beats keyword). A near-match
//    Chunk+Embedding in ws-globex on the SAME theme (proves the tenancy FILTER,
//    not absence, excludes it).
//  - Bi-temporal BrainFacts for an Initech deal: a CLOSED older `stage` version
//    (validTo + expiredAt set, supersededId chain) and a CURRENT open version, so
//    whats_changed { since } and as_of { asOf } have a real transition to report.
//  - A current-version refund-policy ProceduralRecord in ws-acme and a near-match
//    policy ONLY in ws-globex.
//
// EMBEDDINGS: deterministic, THEME-KEYED 1024-dim unit vectors. A query is
// embedded by the SAME theme map (see embedQueryForSeed), so the dense leg
// returns the themed chunk even when it shares no literal token with the query.
// This makes the semantic-beats-keyword proof deterministic and hermetic (no
// Ollama needed for the embedding leg). The real embed() path is exercised by
// the live /query smoke + packages/inference's own tests.
//
// PRIVACY: every text here is DERIVED (no raw bodies, no subjects, no display
// names, no addresses). The privacy assertion (durable-write-assertion.ts) can
// be run over the seeded workspaces and finds 0 forbidden fields.

import { EMBEDDING_DIM, type PrismaClient } from "@connectai/database";

export const EMBED_MODEL = "mxbai-embed-large";

// ---------------------------------------------------------------------------
// Theme-keyed deterministic vectors. Each theme owns one orthogonal-ish basis
// direction; texts (and queries) on the same theme get the SAME direction with
// a tiny per-text jitter so identical themes are near-neighbors and different
// themes are far. The vector is L2-normalized so cosine distance is meaningful.
// ---------------------------------------------------------------------------

export type SeedTheme =
  | "shipping_complaint"
  | "deal_stage"
  | "refund_policy"
  | "unrelated";

const THEME_INDEX: Record<SeedTheme, number> = {
  shipping_complaint: 0,
  deal_stage: 1,
  refund_policy: 2,
  unrelated: 3,
};

/** A deterministic 1024-dim unit vector for a theme (+ optional tiny jitter seed). */
export function themeVector(theme: SeedTheme, jitter = 0): number[] {
  const v = new Array<number>(EMBEDDING_DIM).fill(0);
  const base = THEME_INDEX[theme];
  // Put the dominant mass on a small band of dimensions unique to the theme, so
  // two same-theme vectors are nearly parallel and different-theme vectors are
  // nearly orthogonal.
  for (let i = 0; i < 8; i++) {
    v[base * 8 + i] = 1;
  }
  // Tiny jitter on a far dimension so two same-theme texts are NOT identical but
  // still overwhelmingly aligned.
  if (jitter !== 0) {
    v[512 + (jitter % 256)] = 0.01 * jitter;
  }
  // L2 normalize.
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

/** Embed a QUERY string for the seed by mapping it to a theme (test-only). */
export function embedQueryForSeed(query: string): number[] {
  const q = query.toLowerCase();
  if (/logistic|shipping|delay|frustrat|unhappy|delivery/.test(q)) {
    return themeVector("shipping_complaint");
  }
  if (/deal|stage|pipeline|initech|negotiat/.test(q)) {
    return themeVector("deal_stage");
  }
  if (/refund|return|policy|money.?back/.test(q)) {
    return themeVector("refund_policy");
  }
  return themeVector("unrelated");
}

// ---------------------------------------------------------------------------
// Raw-SQL embedding insert (the vector column is Unsupported; the typed client
// cannot write it). HAND-SCOPED to the workspace, vector bound as a ::vector
// parameter (never concatenated). Mirrors @connectai/database insertEmbedding but
// is inlined here so the fixture controls the id deterministically.
// ---------------------------------------------------------------------------

async function insertSeedEmbedding(
  client: PrismaClient,
  args: {
    id: string;
    workspaceId: string;
    chunkId: string;
    vector: number[];
    // S3 governed-raw: the substrate discriminator. Retrievable chunks are 'raw'
    // (hybridSearch filters WHERE embeddingSource='raw'); a 'derived' embedding is
    // NOT a retrieval source and must NOT be returned by either leg.
    embeddingSource?: "raw" | "derived";
  },
): Promise<void> {
  const literal = `[${args.vector.join(",")}]`;
  const source = args.embeddingSource ?? "raw";
  await client.$executeRaw`
    INSERT INTO "Embedding" ("id", "workspaceId", "chunkId", "vector", "model", "embeddingSource", "createdAt")
    VALUES (${args.id}, ${args.workspaceId}, ${args.chunkId}, ${literal}::vector, ${EMBED_MODEL}, ${source}, now())
  `;
}

export interface SeededWorkspace {
  workspaceId: string;
  connectionId: string;
}

export interface SeededBrain {
  acme: SeededWorkspace & {
    shippingChunkId: string;
    dealEntityId: string;
    closedFactId: string;
    openFactId: string;
    refundPolicyId: string;
  };
  globex: SeededWorkspace & {
    shippingChunkId: string;
    refundPolicyId: string;
    /** A globex-ONLY entity carrying a bi-temporal fact chain (for the get_entity_history cross-ws gate). */
    histEntityId: string;
    histClosedFactId: string;
    histOpenFactId: string;
    /** A globex-ONLY open LEAD with a stale (well past-threshold) last contact (for the find_stale cross-ws gate). */
    staleLeadEntityId: string;
    staleLeadFactId: string;
  };
  /** The transition instant between the closed and open deal-stage facts. */
  dealTransitionAt: Date;
  /** A past instant BEFORE the transition (open fact did not yet exist). */
  beforeTransition: Date;
}

function breadcrumb(provider: string, externalId: string) {
  return {
    provider,
    externalId,
    permalink: `https://example.test/${provider.toLowerCase()}/${externalId}`,
  };
}

async function seedWorkspaceShell(
  client: PrismaClient,
  name: string,
  connectorTypeId: string,
): Promise<SeededWorkspace> {
  const ws = await client.workspace.create({ data: { name } });
  const conn = await client.connection.create({
    data: {
      workspaceId: ws.id,
      connectorTypeId,
      status: "READY",
      // lastSyncAt is intentionally left null: M3 owns writing it, and it is
      // absent at M2, so loadFreshness degrades to "as of last sync (pending)".
      config: {},
    },
  });
  return { workspaceId: ws.id, connectionId: conn.id };
}

async function seedEpisode(
  client: PrismaClient,
  ws: SeededWorkspace,
  externalId: string,
  occurredAt: Date,
): Promise<string> {
  const ep = await client.episode.create({
    data: {
      workspaceId: ws.workspaceId,
      connectionId: ws.connectionId,
      provider: "GMAIL",
      externalId,
      kind: "EMAIL_THREAD",
      occurredAt,
      breadcrumb: breadcrumb("GMAIL", externalId),
      coverageState: "RECENT_WINDOW",
    },
  });
  return ep.id;
}

// S3 governed-raw: seed a RETRIEVABLE chunk. `text` is held as the durable
// `rawText` (the retrieval substrate) and the embedding is tagged
// embeddingSource='raw', so hybridSearch's raw-only legs return it. derivedText is
// also set (schema NOT NULL) but is no longer a retrieval source.
async function seedChunkWithEmbedding(
  client: PrismaClient,
  ws: SeededWorkspace,
  episodeId: string,
  text: string,
  theme: SeedTheme,
  jitter: number,
  externalId: string,
): Promise<string> {
  const chunk = await client.chunk.create({
    data: {
      workspaceId: ws.workspaceId,
      episodeId,
      rawText: text,
      derivedText: text,
      breadcrumb: breadcrumb("GMAIL", externalId),
      tokenCount: text.split(/\s+/).length,
    },
  });
  await insertSeedEmbedding(client, {
    id: `emb_${chunk.id}`,
    workspaceId: ws.workspaceId,
    chunkId: chunk.id,
    vector: themeVector(theme, jitter),
    embeddingSource: "raw",
  });
  return chunk.id;
}

/**
 * Seed the full deterministic brain into TWO workspaces. The caller passes a
 * PrismaClient bound to the throwaway DB. Connector catalog is created once.
 */
export async function seedBrain(client: PrismaClient): Promise<SeededBrain> {
  const connectorType = await client.connectorType.create({
    data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });

  const acme = await seedWorkspaceShell(client, "Acme", connectorType.id);
  const globex = await seedWorkspaceShell(client, "Globex", connectorType.id);

  // --- Shipping-complaint chunk: dense-only matchable for "logistics frustration".
  const acmeEp = await seedEpisode(client, acme, "acme-thread-ship", new Date("2026-05-10T10:00:00Z"));
  const acmeShippingChunkId = await seedChunkWithEmbedding(
    client,
    acme,
    acmeEp,
    "The customer is unhappy with repeated shipping delays on their recent order.",
    "shipping_complaint",
    1,
    "acme-thread-ship",
  );
  // Cross-tenant NEAR-MATCH in globex (same theme): proves the tenant filter,
  // not absence, excludes it from an acme-bound query.
  const globexEp = await seedEpisode(client, globex, "globex-thread-ship", new Date("2026-05-11T10:00:00Z"));
  const globexShippingChunkId = await seedChunkWithEmbedding(
    client,
    globex,
    globexEp,
    "A buyer expressed dissatisfaction about late shipment of their parcel.",
    "shipping_complaint",
    2,
    "globex-thread-ship",
  );

  // --- Bi-temporal Initech deal stage: a closed older version + a current open
  // version, so whats_changed and as_of have a real transition.
  const beforeTransition = new Date("2026-04-15T00:00:00Z");
  const dealTransitionAt = new Date("2026-05-01T00:00:00Z");

  const dealEntity = await client.derivedEntity.create({
    data: {
      workspaceId: acme.workspaceId,
      entityKey: "initech",
      kind: "CUSTOMER",
      attributes: { topic: "annual deal" },
      status: "APPROVED",
      breadcrumb: breadcrumb("GMAIL", "acme-deal-initech"),
    },
  });
  // The CLOSED (Negotiation) version was learned early (an episode at its
  // validFrom), so the coverage floor (earliest synthesized episode) precedes
  // the as_of test instant (mid April). The CURRENT (Closed Won) version lands
  // at the transition.
  const earlyDealEp = await seedEpisode(client, acme, "acme-deal-initech-early", new Date("2026-03-01T00:00:00Z"));
  const dealEp = await seedEpisode(client, acme, "acme-deal-initech", dealTransitionAt);

  // CLOSED older version: stage = Negotiation. valid [valid-start, transition),
  // ingested before the transition, expired at the transition.
  const closedFact = await client.brainFact.create({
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
      derivedEntityId: dealEntity.id,
      episodeId: earlyDealEp.id,
      breadcrumb: breadcrumb("GMAIL", "acme-deal-initech-early"),
    },
  });
  // CURRENT open version: stage = Closed Won. supersedes the closed one.
  const openFact = await client.brainFact.create({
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
      derivedEntityId: dealEntity.id,
      episodeId: dealEp.id,
      supersedesId: closedFact.id,
      breadcrumb: breadcrumb("GMAIL", "acme-deal-initech"),
    },
  });

  // --- Refund policy (confirmed, current) in acme; near-match ONLY in globex.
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

  // --- GLOBEX-ONLY entity with a bi-temporal fact chain (for the
  // get_entity_history cross-workspace gate, T1c). A closed older `stage`
  // version + a current open version, so an acme-bound get_entity_history
  // pointed at THIS globex entity id must return ZERO versions.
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
  const globexHistEarlyEp = await seedEpisode(client, globex, "globex-deal-early", new Date("2026-03-05T00:00:00Z"));
  const globexHistEp = await seedEpisode(client, globex, "globex-deal", new Date("2026-05-02T00:00:00Z"));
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

  // --- GLOBEX-ONLY open LEAD with a stale last-contact (for the find_stale
  // cross-workspace gate, T1c). An open LEAD whose only supporting episode is
  // well past any reasonable threshold (occurred 2025-01), NOT marked closed,
  // so find_stale COLD_LEAD bound to globex WOULD surface it. An acme-bound
  // find_stale must NEVER include this globex entity or its citation.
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
  const globexLeadEp = await seedEpisode(client, globex, "globex-lead-touch", new Date("2025-01-15T00:00:00Z"));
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
      dealEntityId: dealEntity.id,
      closedFactId: closedFact.id,
      openFactId: openFact.id,
      refundPolicyId: acmePolicy.id,
    },
    globex: {
      ...globex,
      shippingChunkId: globexShippingChunkId,
      refundPolicyId: globexPolicy.id,
      histEntityId: globexHistEntity.id,
      histClosedFactId: globexClosedFact.id,
      histOpenFactId: globexOpenFact.id,
      staleLeadEntityId: globexLeadEntity.id,
      staleLeadFactId: globexLeadFact.id,
    },
    dealTransitionAt,
    beforeTransition,
  };
}
