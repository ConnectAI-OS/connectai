// Query-tool runtime dependencies (M2).
//
// The 8 query-tool bodies are dispatched through the bus, which does NOT thread
// a PrismaClient into the execute context (the body reads the F1-scoped module
// singleton). In PRODUCTION that singleton is exactly what we want. But an
// integration test stands up a THROWAWAY database, and in vitest singleFork all
// test files share one process, so the process-wide singleton cannot be rebound
// per-file deterministically. To let a hermetic router/tool integration test
// point the bodies at its throwaway DB (and at a deterministic query embedder)
// WITHOUT racing the singleton, the bodies read their prisma + embedder from
// here, which defaults to the production singleton and is overridable via a
// test-only seam (mirrors @connectai/inference's __set*ForTests pattern).
//
// The seam throws outside a non-prod NODE_ENV so it can never arm in production.

import {
  prisma as defaultPrisma,
  createPrismaClient,
  type PrismaClient,
} from "@connectai/database";
import { embed } from "@connectai/inference";
import type { QueryEmbedder } from "../../retrieval/hybrid-search.js";

let _client: PrismaClient = defaultPrisma;

async function realEmbedder(workspaceId: string, query: string): Promise<number[]> {
  const r = await embed({ workspaceId, texts: [query] });
  if (!r.ok) {
    throw new Error(`query embedding failed (${r.error.code}): ${r.error.message}`);
  }
  const v = r.data.vectors[0];
  if (!v) throw new Error("embed() returned no vector for the query");
  return v;
}

let _embedder: QueryEmbedder = realEmbedder;

/** The PrismaClient the query-tool bodies read (the production singleton by default). */
export function getQueryPrisma(): PrismaClient {
  return _client;
}

// The read-only client the structured_query runner uses for its GUC-scoped
// transaction (agent-data-access Stage 1b', defense in depth). When
// QUERY_DATABASE_URL is set it points at the least-privilege `connectai_query`
// LOGIN role, so the GUC-scoped query also runs under base-table RLS and with
// SELECT-only privileges. When it is UNSET we fall back to the default client:
// the structured_query path keeps working via the already-fail-closed GUC views,
// so this PR is safe to merge before the prod role / env exist. Cached in a
// module singleton so we build at most one extra client per process.
let _readOnlyClient: PrismaClient | undefined;
let _readOnlyOverride: PrismaClient | null = null;
// Guard so the "RLS dormant in prod" warning is emitted at most once per
// process (on first structured_query use), not on every query.
let _warnedReadOnlyUnset = false;

/**
 * The PrismaClient the structured_query runner uses for the GUC-scoped query
 * transaction. Returns a SECOND client bound to QUERY_DATABASE_URL (the
 * connectai_query read-only role) when that env is set, else falls back to
 * getQueryPrisma() (the default client). Cached in a module singleton.
 *
 * The fallback is SAFE: the q_* views stay fail-closed via the per-transaction
 * GUC filter regardless. But running the read path as the privileged default
 * client leaves the base-table RLS / SELECT-only defense-in-depth INERT, so in
 * production we emit a one-time warning that the least-privilege role is unset.
 */
export function getReadOnlyQueryPrisma(): PrismaClient {
  if (_readOnlyOverride !== null) return _readOnlyOverride;
  const url = process.env["QUERY_DATABASE_URL"];
  if (!url) {
    if (!_warnedReadOnlyUnset && process.env["NODE_ENV"] === "production") {
      _warnedReadOnlyUnset = true;
      console.warn(
        "[query] QUERY_DATABASE_URL is unset; structured_query is running as the " +
          "privileged default client and base-table RLS / SELECT-only is DORMANT. " +
          "The q_* views still fail closed via the GUC filter, but to activate the " +
          "RLS defense-in-depth, create the connectai_query LOGIN role and set " +
          "QUERY_DATABASE_URL to its connection string (see deploy/env.production.example).",
      );
    }
    return getQueryPrisma();
  }
  if (!_readOnlyClient) {
    _readOnlyClient = createPrismaClient(url);
  }
  return _readOnlyClient;
}

/** The query embedder the semantic_search body uses (the real embed() by default). */
export function getQueryEmbedder(): QueryEmbedder {
  return _embedder;
}

function isNonProd(): boolean {
  const e = process.env["NODE_ENV"];
  return e === "development" || e === "test";
}

/** Test-only: point the query-tool bodies at a throwaway client. Pass null to restore. */
export function __setQueryPrismaForTests(client: PrismaClient | null): void {
  if (!isNonProd()) {
    throw new Error("__setQueryPrismaForTests must not be called in production");
  }
  _client = client ?? defaultPrisma;
}

/**
 * Test-only: point the structured_query GUC-scoped runner at a throwaway
 * read-only client (e.g. one bound to a LOGIN connectai_query role). Pass null
 * to restore the env-gated default behavior. Mirrors __setQueryPrismaForTests.
 */
export function __setReadOnlyQueryPrismaForTests(client: PrismaClient | null): void {
  if (!isNonProd()) {
    throw new Error("__setReadOnlyQueryPrismaForTests must not be called in production");
  }
  _readOnlyOverride = client;
}

/** Test-only: substitute a deterministic query embedder. Pass null to restore. */
export function __setQueryEmbedderForTests(embedder: QueryEmbedder | null): void {
  if (!isNonProd()) {
    throw new Error("__setQueryEmbedderForTests must not be called in production");
  }
  _embedder = embedder ?? realEmbedder;
}
