// Shared hermetic test harness for the M3 sync suite. Stands up a throwaway pgvector/pgvector:pg16
// (named per-file to avoid the parallel-run collision), applies migrations + manual indexes, and
// builds a factory Prisma client bound to that container. Provides deterministic stubs for
// dispatch / embed and a fixture windowed connector read, so the whole suite is HERMETIC (no Ollama,
// no Anthropic, no live Gmail). The durable-write + cursor-advance + coverage + privacy behavior is
// what is exercised.
//
// PRIVACY: the fixtures supply the RAW values (subject/body/name/address) to assertNoForbiddenDurableFields
// so a leak would be caught; the derived text fed to the pipeline is already no-PII (the connector
// would have synthesize-and-discarded the raw bodies).

// Bind DATABASE_URL at MODULE TOP, before any import that touches @connectai/database, so the process-
// wide prisma singleton (used by checkWorkspaceBudget, F3) resolves env("DATABASE_URL") to THIS test
// container. A fixed high host port avoids the parallel-run collision (M2 uses 5432/4000; the M3
// worktree's m3-pg uses 5434; this suite uses 55590). The container in startTestDb maps to it.
const TEST_PG_PORT = 55590;
const TEST_DB_URL = `postgresql://postgres:postgres@127.0.0.1:${TEST_PG_PORT}/cobrain_test?schema=public`;
process.env["DATABASE_URL"] = TEST_DB_URL;
process.env["NODE_ENV"] = "test";

import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { ok, type AppResult } from "@connectai/result";
import type { LakeRecord, ReadResult, ReadWindow } from "@connectai/connectors-core";
import {
  INGEST_SYSTEM_PROMPT,
  type IngestDispatch,
  type IngestEmbed,
} from "../../../api/src/application/services/ingest/ingest-gmail.js";
import { ENTITY_RESOLVE_SYSTEM_PROMPT } from "../../../api/src/application/services/ingest/entity-resolve.js";

export const EMBED_DIM = 1024;

export interface TestDb {
  prisma: import("@connectai/database").PrismaClient;
  runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
  containerName: string;
  dbUrl: string;
  stop: () => void;
}

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

async function waitForPostgres(containerName: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      sh(`docker exec ${containerName} pg_isready -U postgres`);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error("Postgres did not become ready within 60s");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

// Stand up a dedicated throwaway DB for a test file. port is randomized in a high range so two test
// files in the single fork never collide, and so the M3 worktree's named m3-pg (host 5434) is never
// touched by the suite.
export async function startTestDb(): Promise<TestDb> {
  const containerName = `connectai-m3-pg-${randomUUID().slice(0, 8)}`;
  const port = TEST_PG_PORT;
  const dbUrl = TEST_DB_URL;

  sh(
    `docker run --rm -d --name ${containerName} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=cobrain_test ` +
      `-p ${port}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres(containerName);

  process.env["DATABASE_URL"] = dbUrl;
  process.env["NODE_ENV"] = "test";

  sh(
    `DATABASE_URL='${dbUrl}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`,
  );
  sh(
    `DATABASE_URL='${dbUrl}' npx prisma db execute --file ../../packages/database/prisma/manual-indexes.sql --schema ../../packages/database/prisma/schema.prisma`,
  );

  const db = await import("@connectai/database");
  const prisma = db.createPrismaClient(dbUrl);

  return {
    prisma,
    runWithWorkspace: db.runWithWorkspace,
    containerName,
    dbUrl,
    stop: () => {
      try {
        sh(`docker stop ${containerName}`);
      } catch {
        /* ignore */
      }
    },
  };
}

// A deterministic 1024-dim vector seeded by a string (re-embed of the same text is idempotent).
export function deterministicVector(seed: string): number[] {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  const base = (h >>> 0) % 997;
  return Array.from({ length: EMBED_DIM }, (_, i) => (((base + i) % 13) - 6) / 6);
}

export const stubEmbed: IngestEmbed = async (input) =>
  ok({
    vectors: input.texts.map((t) => deterministicVector(t)),
    model: "mxbai-embed-large",
    dimensions: EMBED_DIM,
  });

// A deterministic dispatch keyed on the system prompt: a single canned DERIVED fact, a no-PII entity
// classification, and a tightened summary. All derived, no PII.
export function makeStubDispatch(
  fact: { statement: string; kind: string; confidence: number } = {
    statement: "The customer agreed to renew the annual contract at the agreed rate.",
    kind: "DECISION",
    confidence: 0.9,
  },
): IngestDispatch {
  return async (input): Promise<AppResult<{ finalText: string }>> => {
    if (input.system === INGEST_SYSTEM_PROMPT) {
      return ok({ finalText: JSON.stringify([fact]) });
    }
    if (input.system === ENTITY_RESOLVE_SYSTEM_PROMPT) {
      return ok({
        finalText: JSON.stringify({ kind: "CUSTOMER", role: "customer", topic: "annual renewal" }),
      });
    }
    return ok({ finalText: "A customer discussed an annual renewal." });
  };
}

// A fixture in-window LakeRecord (already no-PII derived text + a thread breadcrumb).
export function fixtureRecord(
  externalId: string,
  derived: string,
  occurredAt: Date,
): LakeRecord {
  return {
    connectorId: "gmail",
    kind: "email.thread",
    derived,
    breadcrumb: {
      provider: "GMAIL",
      externalId,
      permalink: `https://mail.google.com/mail/u/0/#all/${externalId}`,
    },
    occurredAt,
    participantsHash: "ph_opaque_renewal_cluster",
  };
}

// A fixture windowed connector read. Holds a fixed corpus of records with occurredAt dates + a
// historyId watermark; honors the ReadWindow EXACTLY like the real connector:
//   - window.after  -> only records at/after `after` (proves cold-start reads the recent window, NOT
//     most-recent-N).
//   - window.before -> only records strictly before `before` (the backfill page).
//   - window.sinceCursor -> only records whose threadId is in the `changedSince[cursor]` map (the
//     incremental delta); an unknown cursor returns the full corpus + cursorReset (expired-history
//     fallback).
//   - window.limit  -> caps the in-window result (newest-first), like the connector page cap.
// Returns nextCursor = the current watermark so the orchestrator advances the cursor.
export interface FixtureConnectorState {
  corpus: LakeRecord[];
  historyId: string;
  // cursor -> the threadIds changed since that cursor (the incremental delta). A cursor missing here
  // is treated as EXPIRED (Gmail 404) -> full reconcile + cursorReset.
  changedSince: Record<string, string[]>;
}

export function makeFixtureRead(state: FixtureConnectorState) {
  return async (window: ReadWindow): Promise<AppResult<ReadResult>> => {
    let records = [...state.corpus];
    let cursorReset = false;

    if (window.sinceCursor) {
      const changed = state.changedSince[window.sinceCursor];
      if (changed === undefined) {
        // Expired cursor: reconcile over the date window (fall through to the date filter below).
        cursorReset = true;
      } else {
        const set = new Set(changed);
        records = records.filter((r) => set.has(r.breadcrumb.externalId));
      }
    }

    if (window.after) {
      const after = window.after.getTime();
      records = records.filter((r) => (r.occurredAt ? r.occurredAt.getTime() >= after : true));
    }
    if (window.before) {
      const before = window.before.getTime();
      records = records.filter((r) => (r.occurredAt ? r.occurredAt.getTime() < before : false));
    }

    records.sort((a, b) => (b.occurredAt?.getTime() ?? 0) - (a.occurredAt?.getTime() ?? 0));
    if (window.limit !== undefined && window.limit > 0) {
      records = records.slice(0, window.limit);
    }

    return ok({
      records,
      nextCursor: state.historyId,
      ...(cursorReset ? { cursorReset: true } : {}),
    });
  };
}
