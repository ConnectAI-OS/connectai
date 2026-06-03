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

import { prisma as defaultPrisma, type PrismaClient } from "@connectai/database";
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

/** Test-only: substitute a deterministic query embedder. Pass null to restore. */
export function __setQueryEmbedderForTests(embedder: QueryEmbedder | null): void {
  if (!isNonProd()) {
    throw new Error("__setQueryEmbedderForTests must not be called in production");
  }
  _embedder = embedder ?? realEmbedder;
}
