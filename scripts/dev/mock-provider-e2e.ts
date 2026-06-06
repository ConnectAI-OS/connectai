// mock-provider-e2e: GOVERNED-RAW substrate proof over REAL connectors, runnable WITHOUT docker.
//
// POSTURE (.claude/rules/database.md section 2, GOVERNED-RAW DEFAULT, founder decision 2026-06-05):
// ConnectAI durably stores chunked raw provider content. Raw IS the retrieval substrate. This script
// proves, end to end over REAL connector output, that:
//   - emitted LakeRecord.rawChunks persist as durable Chunk.rawText rows (raw is kept, not dropped),
//   - a Postgres FTS index over rawText recovers a raw-only token (lexical recall of exact SKUs /
//     invoice numbers / coined refs),
//   - a pgvector ANN query keyed on the raw token retrieves the raw chunk,
//   - the synthesized derivedText contains NONE of the raw-only token (raw confined to rawText), and
//   - at the LakeRecord seam the raw secret is recoverable from rawChunks yet ABSENT from every
//     non-rawChunks field (derived / breadcrumb / participantsHash).
// This REPLACES the prior synthesize-and-discard harness (which asserted NO raw in any durable column
// and planted a forbidden raw string into a Chunk to prove a leak-scan; both are obsolete under
// governed-raw, where raw IS durable).
//
// REAL CONNECTORS, MOCK PROVIDER (the Stripe-mock pattern for data sources): the genuine Gmail,
// Calendar, and Granola connectors run against the existing MOCK provider HTTP server
// (scripts/test/provider-mock-server.js). Raw provider payloads flow through the real fetch-backed
// transports and the real parsers, so the rawChunks are genuinely connector-emitted, not hand-built.
//
// NO DOCKER, NO EXTERNAL POSTGRES: the durable layer is @electric-sql/pglite (an in-process Postgres)
// with the `vector` extension. Prisma cannot target pglite without an unavailable socket adapter, so
// the governed-raw Chunk durable layer is modelled with direct pglite SQL (a `chunk` table with
// raw_text, derived_text, an embedding vector(N), an FTS index over raw_text, and an HNSW ANN index),
// mirroring the governed-raw Chunk shape. This proves the SUBSTRATE semantics; the REAL Prisma ingest
// service (Chunk.rawText persistence + embedRaw + FTS) is covered separately by the docker-based
// apps/api/test/ingest/governed-raw-ingest.integration.test.ts.
//
// SYNTHESIZER + EMBEDDINGS: if a local Ollama is reachable at 127.0.0.1:11434 the derived text is the
// REAL Ollama summary (default model qwen3.5:latest) and embeddings are REAL mxbai-embed-large
// vectors. Both are called DIRECTLY here (not through the @connectai/inference chokepoint) so the
// script stays DB-free: the chokepoint's budget gate reads a Workspace row from Postgres, which is the
// docker coupling this rewrite removes. If Ollama is down, the connector's body-free default
// synthesizer + a deterministic local embedding keep the script runnable.
//
// Prereqs: node + pglite (already installed). Ollama at :11434 is OPTIONAL (qwen3.5:latest +
// mxbai-embed-large enrich the derived text + embeddings; otherwise a body-free fallback runs).
// Usage: npx tsx scripts/dev/mock-provider-e2e.ts
//
// No em dashes (CLAUDE.md).

import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { ok, type AppResult } from "@connectai/result";

import { GmailConnector, CalendarConnector, GranolaConnector } from "@connectai/connections";
import { createGranolaTransport } from "../../packages/connections/src/connectors/granola/transport.js";
import { createCalendarTransport } from "../../packages/connections/src/connectors/calendar/transport.js";
import type { GmailSynthesize } from "../../packages/connections/src/connectors/gmail-connector.js";
import type { GranolaSynthesize } from "../../packages/connections/src/connectors/granola-connector.js";
import type { CalendarSynthesize } from "../../packages/connections/src/connectors/calendar-connector.js";
import type { GmailSearchTransport } from "../../packages/connections/src/gmail/search.js";
import type { GmailThreadTransport } from "../../packages/connections/src/gmail/thread.js";
import type { LakeRecord } from "@connectai/connectors-core";

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// The Gmail fixtures (CommonJS) carry the planted raw bodies, the account email, and the coined
// RAW_ONLY_TOKEN (a word that appears ONLY in a raw body, never in any plausible derived summary).
const gmailFixtures = require(join(__dirname, "..", "test", "mock-fixtures", "gmail.js")) as {
  ACCOUNT_EMAIL: string;
  RAW_ONLY_TOKEN: string;
  KNOWN_FORBIDDEN: string[];
};

const ACCOUNT_EMAIL = gmailFixtures.ACCOUNT_EMAIL;
const RAW_ONLY_TOKEN = gmailFixtures.RAW_ONLY_TOKEN; // e.g. "zorptastic"

// Embedding config. mxbai-embed-large is 1024-dim (the brain's single embedding dim,
// packages/inference/src/models.ts COBRAIN_EMBEDDING_DIM). The deterministic fallback uses the same
// dim so the pglite vector column + index are identical whichever path runs.
const OLLAMA_BASE = process.env["OLLAMA_BASE_URL"] ?? "http://127.0.0.1:11434";
const OLLAMA_MODEL = process.env["OLLAMA_MODEL"] ?? "qwen3.5:latest";
const OLLAMA_EMBED_MODEL = process.env["OLLAMA_EMBED_MODEL"] ?? "mxbai-embed-large";
const EMBED_DIM = 1024;

// ---------------------------------------------------------------------------
// Tiny test-report helpers.
// ---------------------------------------------------------------------------
let failures = 0;
function check(label: string, cond: boolean, detail = ""): void {
  const mark = cond ? "PASS" : "FAIL";
  if (!cond) failures++;
  console.log(`  [${mark}] ${label}${detail ? ` -> ${detail}` : ""}`);
}
function phase(title: string): void {
  console.log(`\n=== ${title} ===`);
}

// ---------------------------------------------------------------------------
// Mock provider HTTP server: spawn it, capture the OS-assigned port from stdout, then point the
// connector base-URL override envs at it. Identical handshake to the prior harness.
// ---------------------------------------------------------------------------
async function startMockServer(): Promise<{ baseUrl: string; stop: () => void }> {
  const scriptPath = join(__dirname, "..", "test", "provider-mock-server.js");
  const child: ChildProcess = spawn("node", [scriptPath], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env },
  });
  child.stderr?.on("data", (d) => process.stderr.write(`  [mock] ${String(d).trim()}\n`));

  const port = await new Promise<number>((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("mock server did not print a port in 10s")), 10_000);
    child.stdout?.on("data", (d) => {
      buf += String(d);
      const line = buf.split("\n")[0]?.trim();
      const parsed = line ? parseInt(line, 10) : NaN;
      if (Number.isFinite(parsed) && parsed > 0) {
        clearTimeout(timer);
        resolve(parsed);
      }
    });
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`mock server exited early (${code})`)));
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    stop: () => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Ollama (optional): a direct client, NOT the @connectai/inference chokepoint (whose budget gate
// reads a Postgres Workspace row, the docker coupling this rewrite removes). Probe once at boot.
// ---------------------------------------------------------------------------
async function ollamaReachable(): Promise<boolean> {
  try {
    const res = await fetch(`${OLLAMA_BASE}/api/tags`, { signal: AbortSignal.timeout(2500) });
    return res.ok;
  } catch {
    return false;
  }
}

const SYNTH_SYSTEM =
  "You summarize provider content into a CONCISE DERIVED summary for a company knowledge base. " +
  "Write 1 to 3 plain sentences describing what it is ABOUT and any durable facts worth remembering " +
  "(commitments, dates, decisions, amounts, topics). HARD PRIVACY RULES: do NOT include any email " +
  "address, do NOT include any personal name, do NOT copy any internal reference code or verbatim " +
  "quote; refer to people by role and output derived statements only.";

async function ollamaSynthesize(rawText: string): Promise<string> {
  const res = await fetch(`${OLLAMA_BASE}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: OLLAMA_MODEL,
      stream: false,
      think: false,
      messages: [
        { role: "system", content: SYNTH_SYSTEM },
        { role: "user", content: rawText },
      ],
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`ollama chat ${res.status}`);
  const data = (await res.json()) as { message?: { content?: string } };
  let out = (data.message?.content ?? "").trim();
  // Strip any <think>...</think> the model may emit, then defense-in-depth strip emails.
  out = out.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  out = out.replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, "[redacted-email]");
  return out;
}

async function ollamaEmbed(text: string): Promise<number[]> {
  const res = await fetch(`${OLLAMA_BASE}/api/embeddings`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: OLLAMA_EMBED_MODEL, prompt: text }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`ollama embeddings ${res.status}`);
  const data = (await res.json()) as { embedding?: number[] };
  const v = data.embedding ?? [];
  if (v.length !== EMBED_DIM) throw new Error(`embedding dim ${v.length} != ${EMBED_DIM}`);
  return v;
}

// Deterministic 1024-dim fallback embedding, keyed by token overlap (so an ANN query built from the
// raw token lands nearest the raw chunk). Good enough to exercise the pgvector operator + index.
function fallbackEmbed(text: string): number[] {
  const v = new Array(EMBED_DIM).fill(0);
  for (const w of text.toLowerCase().split(/\W+/).filter(Boolean)) {
    let h = 0;
    for (const c of w) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    v[h % EMBED_DIM] += 1;
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

// ---------------------------------------------------------------------------
// REAL Gmail search + thread transports over GMAIL_API_URL (mirrors server-connectors.ts
// buildGmailTransports(), which is not exported, so it is inlined). Token comes from a mock
// repository (no vault); the transports are genuine fetch-backed { ok, status, data } ports.
// ---------------------------------------------------------------------------
function buildRealGmailTransports(): {
  searchTransport: GmailSearchTransport;
  threadTransport: GmailThreadTransport;
} {
  const apiBase = process.env["GMAIL_API_URL"] ?? "https://gmail.googleapis.com/gmail/v1";
  const fetcher = fetch;

  const fetchThread = async (input: { accessToken: string; threadId: string }) => {
    const response = await fetcher(
      `${apiBase}/users/me/threads/${encodeURIComponent(input.threadId)}?format=full`,
      { headers: { authorization: `Bearer ${input.accessToken}`, accept: "application/json" } },
    );
    const data = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, data };
  };

  const searchTransport: GmailSearchTransport = {
    async searchThreads(input) {
      const url = new URL(`${apiBase}/users/me/threads`);
      url.searchParams.set("q", input.query);
      const response = await fetcher(url.toString(), {
        headers: { authorization: `Bearer ${input.accessToken}`, accept: "application/json" },
      });
      const data = await response.json().catch(() => null);
      return { ok: response.ok, status: response.status, data };
    },
    fetchThread,
    async listHistory(input) {
      const url = new URL(`${apiBase}/users/me/history`);
      url.searchParams.set("startHistoryId", input.startHistoryId);
      if (input.pageToken) url.searchParams.set("pageToken", input.pageToken);
      const response = await fetcher(url.toString(), {
        headers: { authorization: `Bearer ${input.accessToken}`, accept: "application/json" },
      });
      const data = await response.json().catch(() => null);
      return { ok: response.ok, status: response.status, data };
    },
    async getProfileHistoryId(input) {
      const response = await fetcher(`${apiBase}/users/me/profile`, {
        headers: { authorization: `Bearer ${input.accessToken}`, accept: "application/json" },
      });
      const data = await response.json().catch(() => null);
      return { ok: response.ok, status: response.status, data };
    },
  };

  const threadTransport: GmailThreadTransport = {
    fetchThread,
    async markThreadRead() {
      return { ok: true, status: 200, data: null };
    },
  };

  return { searchTransport, threadTransport };
}

// A mock Gmail repository (canned token + the account mailbox address). Only the token source is
// mocked; the transports are real and hit GMAIL_API_URL (the mock server).
function mockGmailRepository() {
  return {
    getAccountAccessToken: async (): Promise<AppResult<string>> => ok("access-token-stub"),
    getAccountEmailAddress: async (): Promise<AppResult<string>> => ok(ACCOUNT_EMAIL),
  };
}

// ---------------------------------------------------------------------------
// The durable governed-raw layer, modelled with direct pglite SQL (Prisma cannot target pglite).
// Mirrors the governed-raw Chunk shape: raw_text (the substrate), derived_text (synthesized),
// embedding vector(1024), an FTS gin index over raw_text, and an HNSW ANN index over the embedding.
// ---------------------------------------------------------------------------
async function bootDurableLayer(): Promise<PGlite> {
  const db = new PGlite({ extensions: { vector } });
  await db.exec("CREATE EXTENSION IF NOT EXISTS vector;");
  await db.exec(`
    CREATE TABLE chunk (
      id text PRIMARY KEY,
      workspace_id text NOT NULL,
      provider text NOT NULL,
      external_id text NOT NULL,
      seq int NOT NULL,
      raw_text text NOT NULL,
      derived_text text,
      embedding vector(${EMBED_DIM}),
      raw_tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', raw_text)) STORED
    );
    CREATE INDEX chunk_raw_fts ON chunk USING gin (raw_tsv);
    CREATE INDEX chunk_ann ON chunk USING hnsw (embedding vector_cosine_ops);
  `);
  return db;
}

// Persist one connector-emitted LakeRecord's rawChunks as durable chunk rows (the ingest-persist
// analog under governed-raw: rawText kept, derived synthesized, embedding over the RAW chunk text).
async function persistRecord(
  db: PGlite,
  workspaceId: string,
  rec: LakeRecord,
  embed: (text: string) => Promise<number[]>,
): Promise<number> {
  let n = 0;
  for (const c of rec.rawChunks ?? []) {
    const vec = await embed(c.text);
    await db.query(
      `INSERT INTO chunk (id, workspace_id, provider, external_id, seq, raw_text, derived_text, embedding)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        `${rec.breadcrumb.externalId}:${c.seq}`,
        workspaceId,
        rec.breadcrumb.provider,
        rec.breadcrumb.externalId,
        c.seq,
        c.text,
        rec.derived,
        JSON.stringify(vec),
      ],
    );
    n++;
  }
  return n;
}

async function main(): Promise<void> {
  console.log("mock-provider-e2e: GOVERNED-RAW proof. REAL Gmail/Calendar/Granola connectors -> MOCK provider server -> pglite durable rawText + FTS + pgvector ANN.\n");

  const ollamaUp = await ollamaReachable();
  console.log(`  Ollama: ${ollamaUp ? `UP (${OLLAMA_MODEL} synth + ${OLLAMA_EMBED_MODEL} embed)` : "DOWN (body-free synth + deterministic local embedding fallback)"}`);

  const synthText = ollamaUp
    ? (raw: string) => ollamaSynthesize(raw)
    : null; // null => use the connector's body-free default synthesizer
  const embed = ollamaUp ? (t: string) => ollamaEmbed(t) : async (t: string) => fallbackEmbed(t);

  const workspaceId = "w-mockprov";

  phase("0. Boot mock provider server + pglite (pgvector) durable layer");
  const mock = await startMockServer();
  process.env["GMAIL_API_URL"] = `${mock.baseUrl}/gmail/v1`;
  process.env["GOOGLE_CALENDAR_API_URL"] = `${mock.baseUrl}/calendar/v3`;
  process.env["GRANOLA_API_URL"] = `${mock.baseUrl}/granola/v1`;
  console.log(`  mock server: ${mock.baseUrl}`);

  const db = await bootDurableLayer();
  check("pglite booted with pgvector; chunk(raw_text, derived_text, embedding) + FTS(gin) + HNSW(ann) created", true);

  try {
    // -------------------------------------------------------------------------
    // 1. Drive the REAL connectors against the mock server -> real LakeRecord.rawChunks.
    // -------------------------------------------------------------------------
    phase("1. REAL connectors (mock repos/keys, real transports) -> mock provider -> LakeRecord.rawChunks");

    // --- Gmail: GmailSynthesize is async-capable, so the REAL Ollama synthesizer runs here. ---
    const { searchTransport, threadTransport } = buildRealGmailTransports();
    const gmailSynthesize: GmailSynthesize = synthText
      ? async ({ messages }) => synthText(messages.map((m) => m.body).join("\n\n"))
      : undefined!;
    const gmailConnector = new GmailConnector({
      repository: mockGmailRepository(),
      searchTransport,
      threadTransport,
      ...(gmailSynthesize ? { synthesize: gmailSynthesize } : {}),
    });
    const gmailRes = await gmailConnector.read({
      kind: "email.thread",
      workspaceId,
      providerAccountId: ACCOUNT_EMAIL,
    });
    check("[Gmail] read() ok", gmailRes.ok, gmailRes.ok ? `${gmailRes.data.records.length} records` : `${gmailRes.error.code}: ${gmailRes.error.message}`);
    const gmailRecords = gmailRes.ok ? gmailRes.data.records : [];

    // --- Calendar: CalendarSynthesize is SYNCHRONOUS (cannot await Ollama inline), so it stays
    //     body-free here. The raw event title/description still flow to durable rawChunks. ---
    const calendarConnector = new CalendarConnector({
      repository: { getAccountAccessToken: async (): Promise<AppResult<string>> => ok("access-token-stub") },
      transport: createCalendarTransport(fetch),
      synthesize: ((): CalendarSynthesize => ({ start, attendeeCount }) =>
        `Calendar event${start ? ` starting ${start}` : ""}${attendeeCount > 0 ? ` with ${attendeeCount} attendee(s)` : ""}.`)(),
    });
    const calRes = await calendarConnector.read({
      kind: "calendar.event",
      workspaceId,
      providerAccountId: "primary",
    });
    check("[Calendar] read() ok", calRes.ok, calRes.ok ? `${calRes.data.records.length} records` : `${calRes.error.code}: ${calRes.error.message}`);
    const calRecords = calRes.ok ? calRes.data.records : [];

    // --- Granola: GranolaSynthesize is async-capable, so the REAL Ollama synthesizer runs here. ---
    const granolaSynthesize: GranolaSynthesize | undefined = synthText
      ? async ({ text }) => synthText(text)
      : undefined;
    const granolaConnector = new GranolaConnector({
      client: createGranolaTransport({ apiKey: "grn_mock_key", fetcher: fetch }),
      ...(granolaSynthesize ? { synthesize: granolaSynthesize } : {}),
    });
    const granolaRes = await granolaConnector.read({
      kind: "meeting.transcript",
      workspaceId,
      providerAccountId: "granola-mock-account",
    });
    check("[Granola] read() ok", granolaRes.ok, granolaRes.ok ? `${granolaRes.data.records.length} records` : `${granolaRes.error.code}: ${granolaRes.error.message}`);
    const granolaRecords = granolaRes.ok ? granolaRes.data.records : [];

    const allRecords = [...gmailRecords, ...calRecords, ...granolaRecords];
    const withRaw = allRecords.filter((r) => (r.rawChunks?.length ?? 0) > 0);
    check(
      "connectors emitted rawChunks (GOVERNED-RAW: raw IS carried across the seam)",
      withRaw.length >= 1,
      `${withRaw.length}/${allRecords.length} records carry rawChunks`,
    );

    // The Gmail record carrying the coined RAW_ONLY_TOKEN (the Acme-renewal thread body).
    const tokenRecord = gmailRecords.find((r) =>
      (r.rawChunks ?? []).some((c) => c.text.includes(RAW_ONLY_TOKEN)),
    );
    check(
      `a Gmail record's rawChunks carry the coined raw-only token "${RAW_ONLY_TOKEN}"`,
      !!tokenRecord,
      tokenRecord ? `externalId=${tokenRecord.breadcrumb.externalId}` : "not found in any rawChunk",
    );

    // -------------------------------------------------------------------------
    // 2. LakeRecord-seam invariant: raw recoverable from rawChunks, ABSENT from every non-rawChunks field.
    // -------------------------------------------------------------------------
    phase("2. LakeRecord seam: raw confined to rawChunks");
    if (tokenRecord) {
      const reconstructed = (tokenRecord.rawChunks ?? []).map((c) => c.text).join("");
      check("raw-only token recoverable from rawChunks", reconstructed.includes(RAW_ONLY_TOKEN));
      const nonRaw = JSON.stringify({ ...tokenRecord, rawChunks: undefined });
      check(
        "raw-only token ABSENT from every non-rawChunks field (derived/breadcrumb/participantsHash)",
        !nonRaw.includes(RAW_ONLY_TOKEN),
        nonRaw.includes(RAW_ONLY_TOKEN) ? "LEAKED into a non-rawChunks field" : "confined to rawChunks",
      );
    }

    // -------------------------------------------------------------------------
    // 3. Persist rawChunks as durable chunk rows (rawText + derived + embedding over RAW).
    // -------------------------------------------------------------------------
    phase("3. Persist connector rawChunks as durable chunk rows (rawText kept, derived synthesized, embedding over raw)");
    if (!ollamaUp) {
      console.log("  (Ollama down: embedding via deterministic local fallback; derived via connector body-free synth)");
    } else {
      console.log("  (embedding each raw chunk via mxbai-embed-large; this may take a few seconds)...");
    }
    let persisted = 0;
    for (const rec of withRaw) {
      persisted += await persistRecord(db, workspaceId, rec, embed);
    }
    const rowCount = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM chunk`)).rows[0]!.n;
    check("durable chunk rows persisted (rawText + embedding)", rowCount >= 1 && rowCount === persisted, `${rowCount} rows`);

    // -------------------------------------------------------------------------
    // 4. GOVERNED-RAW invariants over the durable substrate.
    // -------------------------------------------------------------------------
    phase("4. GOVERNED-RAW invariants over the durable pglite substrate");

    // 4a) Durability: rawText round-trips and reconstructs the planted raw secret.
    const back = (await db.query<{ raw_text: string }>(`SELECT raw_text FROM chunk ORDER BY external_id, seq`)).rows;
    const durableRaw = back.map((r) => r.raw_text).join("\n");
    check(
      "rawChunks ARE durably stored: rawText round-trips and reconstructs the raw secret",
      durableRaw.includes(RAW_ONLY_TOKEN),
      durableRaw.includes(RAW_ONLY_TOKEN) ? `${back.length} rawText rows` : "raw secret missing from durable rawText",
    );

    // 4b) FTS over rawText finds the raw-only token (lexical recall of exact terms).
    const fts = await db.query<{ id: string }>(
      `SELECT id FROM chunk WHERE raw_tsv @@ plainto_tsquery('english', $1)`,
      [RAW_ONLY_TOKEN],
    );
    check(
      `FTS over rawText recovers the raw-only token "${RAW_ONLY_TOKEN}"`,
      fts.rows.length >= 1,
      `${fts.rows.length} matching row(s)`,
    );

    // 4c) pgvector ANN over a raw-keyed query vector returns the raw chunk.
    const qVec = JSON.stringify(await embed(`${RAW_ONLY_TOKEN} acme renewal contract`));
    const ann = await db.query<{ id: string; raw_text: string; dist: number }>(
      `SELECT id, raw_text, embedding <=> $1 AS dist FROM chunk ORDER BY embedding <=> $1 LIMIT 3`,
      [qVec],
    );
    const annHit = ann.rows.some((r) => r.raw_text.includes(RAW_ONLY_TOKEN));
    check(
      "pgvector ANN over a raw-keyed query vector returns the raw chunk (top-3)",
      annHit,
      ann.rows.length > 0 ? `nearest dist=${ann.rows[0]!.dist.toFixed(4)}` : "ANN returned no rows",
    );

    // 4d) derivedText is synthesized and contains NONE of the raw-only token (raw confined to rawText).
    const derivedRows = (await db.query<{ derived_text: string | null }>(`SELECT derived_text FROM chunk`)).rows;
    const derivedCorpus = derivedRows.map((r) => r.derived_text ?? "").join("\n");
    check(
      "derivedText is synthesized and contains NONE of the raw-only token (raw confined to rawText)",
      !derivedCorpus.includes(RAW_ONLY_TOKEN),
      derivedCorpus.includes(RAW_ONLY_TOKEN) ? "raw-only token LEAKED into derivedText" : "derived is raw-free",
    );
    // Show a sample derived line so a human can see real synthesis vs the fallback.
    const sampleDerived = derivedRows.find((r) => (r.derived_text ?? "").length > 0)?.derived_text;
    if (sampleDerived) console.log(`  sample derivedText: ${sampleDerived.slice(0, 160)}${sampleDerived.length > 160 ? "..." : ""}`);

    // -------------------------------------------------------------------------
    // Result.
    // -------------------------------------------------------------------------
    phase("Result");
    if (failures === 0) {
      console.log(
        "  ALL CHECKS PASSED: real connectors -> mock provider -> durable rawText rows -> FTS + pgvector ANN recall; derived raw-free; raw confined to rawChunks. (GOVERNED-RAW)\n",
      );
    } else {
      console.log(`  ${failures} CHECK(S) FAILED.\n`);
    }
  } finally {
    await db.close();
    mock.stop();
  }
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e: unknown) => {
  console.error("mock-provider-e2e threw:", e instanceof Error ? (e.stack ?? e.message) : e);
  process.exit(1);
});
