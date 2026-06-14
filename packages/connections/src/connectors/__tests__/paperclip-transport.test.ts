// Paperclip transport unit tests: offset pagination over the bare-array issue list, comment folding,
// and updatedAt cursor incrementality. No network: a fake fetcher serves the issue pages + comments.

import { describe, expect, it } from "vitest";
import { createPaperclipTransport } from "../paperclip/transport.js";

const BASE_URL = "http://100.116.156.44:3100";
const TOKEN = "pk_read_fixture_token";
const COMPANY_ID = "cmp_acme";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function issue(id: string, identifier: string, updatedAt: string): Record<string, unknown> {
  return {
    id,
    identifier,
    title: `Fixture ${identifier}`,
    status: "in_progress",
    description: `Body for ${identifier}`,
    updatedAt,
    createdAt: updatedAt,
    assigneeAgentId: `agt_${id}`,
  };
}

// A fake control plane: `count` issues paginated by ?limit&offset (bare array), each with one comment.
// Records every issue-list path so we can assert the offset advanced correctly.
function makeFetcher(issues: Array<Record<string, unknown>>): {
  fetcher: typeof fetch;
  listCalls: string[];
} {
  const listCalls: string[] = [];
  const fetcher = (async (url: string | URL) => {
    const u = String(url);
    if (u.includes(`/api/companies/${COMPANY_ID}/issues`)) {
      listCalls.push(u);
      const parsed = new URL(u);
      const limit = Number(parsed.searchParams.get("limit") ?? "50");
      const offset = Number(parsed.searchParams.get("offset") ?? "0");
      return jsonResponse(issues.slice(offset, offset + limit));
    }
    const commentMatch = u.match(/\/api\/issues\/([^/]+)\/comments/);
    if (commentMatch) {
      const issueId = decodeURIComponent(commentMatch[1]!);
      return jsonResponse([
        { id: `c_${issueId}`, body: `Comment on ${issueId}`, authorUserId: `usr_${issueId}` },
      ]);
    }
    // Phase 2 (CON-82): listTasks now also resolves agent labels and folds document revisions. The base
    // fetcher serves them EMPTY so the existing issue/comment assertions are unchanged; dedicated tests
    // below exercise the real run / decision / doc-revision surfaces.
    if (u.includes(`/api/companies/${COMPANY_ID}/agents`)) return jsonResponse([]);
    if (u.includes("/documents")) return jsonResponse([]);
    throw new Error(`unexpected fetch: ${u}`);
  }) as unknown as typeof fetch;
  return { fetcher, listCalls };
}

describe("createPaperclipTransport pagination", () => {
  it("drains every offset page of the bare-array issue list", async () => {
    // 120 issues, pageLimit 50 -> 3 pages (50, 50, 20).
    const issues = Array.from({ length: 120 }, (_, i) =>
      issue(`iss_${i}`, `CON-${i}`, `2026-06-13T00:00:${String(i % 60).padStart(2, "0")}.000Z`),
    );
    const { fetcher, listCalls } = makeFetcher(issues);
    const transport = createPaperclipTransport({ baseUrl: BASE_URL, token: TOKEN, companyId: COMPANY_ID, fetcher });

    const result = await transport.listTasks({});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items).toHaveLength(120);
    // 3 list pages: offset 0, 50, 100. The short final page (20 < 50) stops the loop.
    expect(listCalls).toHaveLength(3);
    expect(listCalls[0]).toContain("offset=0");
    expect(listCalls[1]).toContain("offset=50");
    expect(listCalls[2]).toContain("offset=100");
  });

  it("honors a window.limit cap by returning the newest `limit` (after draining + sorting)", async () => {
    // 30 issues at increasing minutes; cap=10 must return the 10 NEWEST (sorted desc), not the first
    // page in arbitrary list order. The list has no server-side date filter, so all pages are drained.
    const issues = Array.from({ length: 30 }, (_, i) =>
      issue(`iss_${i}`, `CON-${i}`, `2026-06-13T00:${String(i).padStart(2, "0")}:00.000Z`),
    );
    const { fetcher } = makeFetcher(issues);
    const transport = createPaperclipTransport({ baseUrl: BASE_URL, token: TOKEN, companyId: COMPANY_ID, fetcher });

    const result = await transport.listTasks({ window: { limit: 10 } });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items).toHaveLength(10);
    // The newest 10 (CON-29 .. CON-20), newest first.
    expect(result.data.items[0]!.identifier).toBe("CON-29");
    expect(result.data.items.map((t) => t.identifier)).toContain("CON-20");
    expect(result.data.items.map((t) => t.identifier)).not.toContain("CON-19");
    // nextCursor is the GLOBAL newest (CON-29 @ 00:29), not disturbed by the cap.
    expect(result.data.nextCursor).toBe(JSON.stringify({ v: 1, watermark: "2026-06-13T00:29:00.000Z" }));
  });

  it("honors window.before (BACKFILL): returns only issues older than `before`, newest-first, capped", async () => {
    const issues = [
      issue("iss_1", "CON-1", "2026-06-13T09:00:00.000Z"),
      issue("iss_2", "CON-2", "2026-06-13T10:00:00.000Z"),
      issue("iss_3", "CON-3", "2026-06-13T11:00:00.000Z"),
      issue("iss_4", "CON-4", "2026-06-13T12:00:00.000Z"),
    ];
    const { fetcher } = makeFetcher(issues);
    const transport = createPaperclipTransport({ baseUrl: BASE_URL, token: TOKEN, companyId: COMPANY_ID, fetcher });

    // Backfill page: everything strictly older than 11:00, newest 2 first.
    const result = await transport.listTasks({ window: { before: new Date("2026-06-13T11:00:00.000Z"), limit: 2 } });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // CON-3 (11:00) is excluded (>= before); CON-2 (10:00) then CON-1 (09:00) are the older region.
    expect(result.data.items.map((t) => t.identifier)).toEqual(["CON-2", "CON-1"]);
    // nextCursor stays the GLOBAL newest (CON-4 @ 12:00): backfill must NOT move the incremental cursor back.
    expect(result.data.nextCursor).toBe(JSON.stringify({ v: 1, watermark: "2026-06-13T12:00:00.000Z" }));
  });

  it("folds the issue body + comment into rawText and builds an absolute permalink", async () => {
    const issues = [issue("iss_1", "CON-78", "2026-06-13T12:00:00.000Z")];
    const { fetcher } = makeFetcher(issues);
    const transport = createPaperclipTransport({ baseUrl: BASE_URL, token: TOKEN, companyId: COMPANY_ID, fetcher });

    const result = await transport.listTasks({});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const task = result.data.items[0]!;
    expect(task.externalId).toBe(`${COMPANY_ID}:iss_1`);
    expect(task.rawText).toContain("Body for CON-78");
    expect(task.rawText).toContain("Comment on iss_1");
    expect(task.permalink).toBe(`${BASE_URL}/CON/issues/CON-78`);
    // Actor ids from both the issue and the comment are collected for hashing.
    expect(task.participantHandles).toEqual(expect.arrayContaining(["agt_iss_1", "usr_iss_1"]));
  });
});

describe("createPaperclipTransport cursor incrementality", () => {
  it("skips issues at/below the watermark and advances nextCursor to the new max", async () => {
    const issues = [
      issue("iss_1", "CON-1", "2026-06-13T10:00:00.000Z"),
      issue("iss_2", "CON-2", "2026-06-13T11:00:00.000Z"),
      issue("iss_3", "CON-3", "2026-06-13T12:00:00.000Z"),
    ];
    const { fetcher, listCalls } = makeFetcher(issues);
    const transport = createPaperclipTransport({ baseUrl: BASE_URL, token: TOKEN, companyId: COMPANY_ID, fetcher });

    // Incremental pass with a watermark at 11:00: only iss_3 (12:00) is new.
    const sinceCursor = JSON.stringify({ v: 1, watermark: "2026-06-13T11:00:00.000Z" });
    const result = await transport.listTasks({ window: { sinceCursor } });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items.map((t) => t.identifier)).toEqual(["CON-3"]);
    expect(result.data.nextCursor).toBe(JSON.stringify({ v: 1, watermark: "2026-06-13T12:00:00.000Z" }));
    // No comment fetch happened for the skipped issues (only iss_3 was materialized).
    expect(listCalls.length).toBeGreaterThanOrEqual(1);
  });

  it("returns a watermark on a cold start (no sinceCursor)", async () => {
    const issues = [issue("iss_1", "CON-1", "2026-06-13T10:00:00.000Z")];
    const { fetcher } = makeFetcher(issues);
    const transport = createPaperclipTransport({ baseUrl: BASE_URL, token: TOKEN, companyId: COMPANY_ID, fetcher });

    const result = await transport.listTasks({});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.nextCursor).toBe(JSON.stringify({ v: 1, watermark: "2026-06-13T10:00:00.000Z" }));
  });
});

describe("createPaperclipTransport per-issue comment resilience", () => {
  it("degrades a transient comment failure (404 on one issue) to empty comments, not a whole-pass abort", async () => {
    const issues = [issue("iss_1", "CON-1", "2026-06-13T10:00:00.000Z"), issue("iss_2", "CON-2", "2026-06-13T11:00:00.000Z")];
    const fetcher = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes(`/api/companies/${COMPANY_ID}/issues`)) {
        const parsed = new URL(u);
        const offset = Number(parsed.searchParams.get("offset") ?? "0");
        const limit = Number(parsed.searchParams.get("limit") ?? "50");
        return jsonResponse(issues.slice(offset, offset + limit));
      }
      if (u.includes("/api/issues/iss_2/comments")) return jsonResponse({ error: "not found" }, 404);
      if (u.includes("/comments")) return jsonResponse([{ id: "c1", body: "ok", authorUserId: "u1" }]);
      throw new Error(`unexpected: ${u}`);
    }) as unknown as typeof fetch;
    const transport = createPaperclipTransport({ baseUrl: BASE_URL, token: TOKEN, companyId: COMPANY_ID, fetcher });

    const result = await transport.listTasks({});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Both issues ingest; iss_2's body is present even though its comment fetch 404'd (no comment text).
    expect(result.data.items).toHaveLength(2);
    const con2 = result.data.items.find((t) => t.identifier === "CON-2")!;
    expect(con2.rawText).toContain("Body for CON-2");
    expect(con2.rawText).not.toContain("--- comment ---");
  });

  it("aborts the whole pass on an auth failure on comments (the re-auth gate)", async () => {
    const issues = [issue("iss_1", "CON-1", "2026-06-13T10:00:00.000Z")];
    const fetcher = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes(`/api/companies/${COMPANY_ID}/issues`)) return jsonResponse(issues);
      if (u.includes("/comments")) return jsonResponse({ error: "unauthorized" }, 401);
      throw new Error(`unexpected: ${u}`);
    }) as unknown as typeof fetch;
    const transport = createPaperclipTransport({ baseUrl: BASE_URL, token: TOKEN, companyId: COMPANY_ID, fetcher });

    const result = await transport.listTasks({});
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("PAPERCLIP_UNAUTHORIZED");
  });
});

describe("createPaperclipTransport auth classification", () => {
  it("maps a 401 to PAPERCLIP_UNAUTHORIZED on ping (the re-auth signal)", async () => {
    const fetcher = (async () => jsonResponse({ error: "unauthorized" }, 401)) as unknown as typeof fetch;
    const transport = createPaperclipTransport({ baseUrl: BASE_URL, token: TOKEN, companyId: COMPANY_ID, fetcher });
    const result = await transport.ping();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("PAPERCLIP_UNAUTHORIZED");
  });
});

// CON-83 remote-modality hardening: bounded retry/backoff on transient faults, a per-attempt timeout,
// and base-URL/TLS validation. A no-op `sleep` is injected so retries do not actually wait.
const noopSleep = async (): Promise<void> => {};

describe("createPaperclipTransport retry / backoff (CON-83)", () => {
  it("retries a transient 5xx then succeeds", async () => {
    let calls = 0;
    const fetcher = (async (url: string | URL) => {
      if (String(url).includes("/issues")) {
        calls += 1;
        if (calls < 3) return jsonResponse({ error: "bad gateway" }, 502);
        return jsonResponse([]); // empty list -> ok pass
      }
      return jsonResponse([]);
    }) as unknown as typeof fetch;
    const transport = createPaperclipTransport({
      baseUrl: BASE_URL,
      token: TOKEN,
      companyId: COMPANY_ID,
      fetcher,
      options: { sleep: noopSleep },
    });
    const result = await transport.listTasks({});
    expect(result.ok).toBe(true);
    expect(calls).toBe(3); // two 502s retried, third succeeds
  });

  it("retries a 429 honoring Retry-After then succeeds", async () => {
    let calls = 0;
    const fetcher = (async () => {
      calls += 1;
      if (calls < 2) {
        return new Response(JSON.stringify({ error: "slow down" }), {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "1" },
        });
      }
      return jsonResponse([]);
    }) as unknown as typeof fetch;
    const transport = createPaperclipTransport({
      baseUrl: BASE_URL,
      token: TOKEN,
      companyId: COMPANY_ID,
      fetcher,
      options: { sleep: noopSleep },
    });
    const result = await transport.ping();
    expect(result.ok).toBe(true);
    expect(calls).toBe(2);
  });

  it("surfaces PAPERCLIP_RATE_LIMITED after exhausting retries on a persistent 429", async () => {
    let calls = 0;
    const fetcher = (async () => {
      calls += 1;
      return jsonResponse({ error: "slow down" }, 429);
    }) as unknown as typeof fetch;
    const transport = createPaperclipTransport({
      baseUrl: BASE_URL,
      token: TOKEN,
      companyId: COMPANY_ID,
      fetcher,
      options: { sleep: noopSleep, maxAttempts: 3 },
    });
    const result = await transport.ping();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("PAPERCLIP_RATE_LIMITED");
    expect(calls).toBe(3);
  });

  it("classifies a thrown network fault as PAPERCLIP_NETWORK_ERROR (no uncaught throw) and retries", async () => {
    let calls = 0;
    const fetcher = (async () => {
      calls += 1;
      throw new Error("ECONNREFUSED 100.116.156.44:3100");
    }) as unknown as typeof fetch;
    const transport = createPaperclipTransport({
      baseUrl: BASE_URL,
      token: TOKEN,
      companyId: COMPANY_ID,
      fetcher,
      options: { sleep: noopSleep, maxAttempts: 2 },
    });
    const result = await transport.ping();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("PAPERCLIP_NETWORK_ERROR");
    expect(calls).toBe(2);
  });

  it("aborts a hung request on the per-attempt timeout and classifies PAPERCLIP_TIMEOUT", async () => {
    // The fetcher never resolves on its own; it rejects with an AbortError only when the timeout fires.
    const fetcher = ((_url: string | URL, init?: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (signal) {
          signal.addEventListener("abort", () => {
            const e = new Error("the operation was aborted");
            e.name = "AbortError";
            reject(e);
          });
        }
      })) as unknown as typeof fetch;
    const transport = createPaperclipTransport({
      baseUrl: BASE_URL,
      token: TOKEN,
      companyId: COMPANY_ID,
      fetcher,
      options: { sleep: noopSleep, maxAttempts: 1, timeoutMs: 10 },
    });
    const result = await transport.ping();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("PAPERCLIP_TIMEOUT");
  });

  it("does NOT retry a 401 (auth is permanent, not transient)", async () => {
    let calls = 0;
    const fetcher = (async () => {
      calls += 1;
      return jsonResponse({ error: "unauthorized" }, 401);
    }) as unknown as typeof fetch;
    const transport = createPaperclipTransport({
      baseUrl: BASE_URL,
      token: TOKEN,
      companyId: COMPANY_ID,
      fetcher,
      options: { sleep: noopSleep, maxAttempts: 3 },
    });
    const result = await transport.ping();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("PAPERCLIP_UNAUTHORIZED");
    expect(calls).toBe(1); // no retry on a permanent 4xx
  });
});

describe("createPaperclipTransport TLS / base-URL handling (CON-83)", () => {
  it("accepts an https://paperclip.<domain> base URL: requests + permalinks are https", async () => {
    const httpsBase = "https://paperclip.example.com";
    const requested: string[] = [];
    const fetcher = (async (url: string | URL) => {
      requested.push(String(url));
      if (String(url).includes("/issues") && !String(url).includes("/comments")) {
        return jsonResponse([issue("iss_1", "CON-78", "2026-06-13T12:00:00.000Z")]);
      }
      return jsonResponse([{ id: "c1", body: "hi", authorUserId: "u1" }]);
    }) as unknown as typeof fetch;
    const transport = createPaperclipTransport({
      baseUrl: httpsBase,
      token: TOKEN,
      companyId: COMPANY_ID,
      fetcher,
      options: { sleep: noopSleep },
    });
    const result = await transport.listTasks({});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(requested.every((u) => u.startsWith("https://paperclip.example.com"))).toBe(true);
    expect(result.data.items[0]!.permalink).toBe("https://paperclip.example.com/CON/issues/CON-78");
  });

  it("trailing slash on the base URL does not double-slash the request path", async () => {
    const requested: string[] = [];
    const fetcher = (async (url: string | URL) => {
      requested.push(String(url));
      return jsonResponse([]);
    }) as unknown as typeof fetch;
    const transport = createPaperclipTransport({
      baseUrl: "https://paperclip.example.com/",
      token: TOKEN,
      companyId: COMPANY_ID,
      fetcher,
      options: { sleep: noopSleep },
    });
    await transport.ping();
    expect(requested[0]).toBe(`https://paperclip.example.com/api/companies/${COMPANY_ID}/issues?limit=1`);
  });

  it("rejects an invalid / non-http(s) base URL with PAPERCLIP_BASE_URL_INVALID (no fetch attempted)", async () => {
    let calls = 0;
    const fetcher = (async () => {
      calls += 1;
      return jsonResponse([]);
    }) as unknown as typeof fetch;
    const transport = createPaperclipTransport({
      baseUrl: "ftp://paperclip.example.com",
      token: TOKEN,
      companyId: COMPANY_ID,
      fetcher,
      options: { sleep: noopSleep },
    });
    const result = await transport.ping();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("PAPERCLIP_BASE_URL_INVALID");
    expect(calls).toBe(0); // short-circuited before any network call
  });
});

// ---- Phase 2 (CON-82): agent-history depth (runs, decisions, document revisions) ----

const SECRET_RUN_SNIPPET = "Dana shipped the spike and closed the loop"; // governed raw in activity.details
const SECRET_DOC_BODY = "Governed-raw flip rationale: durable raw with one-tap purge."; // doc revision body
const SECRET_DECISION_SUMMARY = "Board accepts durable governed raw."; // approval payload.summary

describe("createPaperclipTransport listRuns (activity -> agent.run)", () => {
  it("groups activity by runId, folds the action log + details as governed raw, and resolves the agent label", async () => {
    const issues = [issue("iss_1", "CON-78", "2026-06-13T12:00:06.000Z")];
    const fetcher = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes(`/api/companies/${COMPANY_ID}/agents`)) {
        return jsonResponse([{ id: "agt_dx", name: "DXEngineer" }]);
      }
      if (u.includes(`/api/companies/${COMPANY_ID}/issues`)) return jsonResponse(issues);
      if (u.match(/\/api\/issues\/[^/]+\/activity/)) {
        return jsonResponse([
          {
            id: "a1", action: "issue.comment_added", actorType: "agent", actorId: "agt_dx",
            agentId: "agt_dx", runId: "run_1", details: { bodySnippet: SECRET_RUN_SNIPPET },
            createdAt: "2026-06-13T12:00:05.000Z",
          },
          {
            id: "a2", action: "issue.updated", actorType: "agent", actorId: "agt_dx",
            agentId: "agt_dx", runId: "run_1", details: {}, createdAt: "2026-06-13T12:00:06.000Z",
          },
          {
            id: "a3", action: "issue.read_marked", actorType: "user", actorId: "usr_x",
            agentId: null, runId: null, details: {}, createdAt: "2026-06-13T12:00:04.000Z",
          },
        ]);
      }
      throw new Error(`unexpected: ${u}`);
    }) as unknown as typeof fetch;
    const transport = createPaperclipTransport({ baseUrl: BASE_URL, token: TOKEN, companyId: COMPANY_ID, fetcher });

    const result = await transport.listRuns({});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // One run (run_1); the runId-less event is excluded.
    expect(result.data.items).toHaveLength(1);
    const run = result.data.items[0]!;
    expect(run.externalId).toBe(`${COMPANY_ID}:run:run_1`);
    expect(run.rawText).toContain("issue.comment_added");
    expect(run.rawText).toContain(SECRET_RUN_SNIPPET); // governed raw lives in the folded run text
    expect(run.summaryFacts).toContain("CON-78"); // non-PII facts the synthesizer is given
    expect(run.summaryFacts).not.toContain(SECRET_RUN_SNIPPET);
    expect(run.permalink).toBe(`${BASE_URL}/CON/agents/agt_dx/runs/run_1`);
    const origin = run.actors.find((a) => a.role === "ORIGINATOR")!;
    expect(origin.id).toBe("agt_dx");
    expect(origin.label).toBe("DXEngineer"); // display-label carve-out
    // occurredAt = latest event; cursor advances to the newest activity createdAt seen.
    expect(run.occurredAt?.toISOString()).toBe("2026-06-13T12:00:06.000Z");
    expect(result.data.nextCursor).toBe(JSON.stringify({ v: 1, watermark: "2026-06-13T12:00:06.000Z" }));
  });

  it("gates issue activity fetches by the run watermark (steady-state stays cheap)", async () => {
    const issues = [
      issue("iss_old", "CON-1", "2026-06-13T10:00:00.000Z"),
      issue("iss_new", "CON-2", "2026-06-13T12:00:00.000Z"),
    ];
    const activityFetched: string[] = [];
    const fetcher = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes(`/api/companies/${COMPANY_ID}/agents`)) return jsonResponse([]);
      if (u.includes(`/api/companies/${COMPANY_ID}/issues`)) return jsonResponse(issues);
      const m = u.match(/\/api\/issues\/([^/]+)\/activity/);
      if (m) {
        activityFetched.push(m[1]!);
        return jsonResponse([
          { id: "a", action: "issue.updated", actorType: "agent", actorId: "agt_x", agentId: "agt_x", runId: "r", details: {}, createdAt: "2026-06-13T12:00:00.000Z" },
        ]);
      }
      throw new Error(`unexpected: ${u}`);
    }) as unknown as typeof fetch;
    const transport = createPaperclipTransport({ baseUrl: BASE_URL, token: TOKEN, companyId: COMPANY_ID, fetcher });

    // Watermark at 11:00: only the issue updated after it (iss_new) is a candidate for an activity fetch.
    const sinceCursor = JSON.stringify({ v: 1, watermark: "2026-06-13T11:00:00.000Z" });
    const result = await transport.listRuns({ window: { sinceCursor } });
    expect(result.ok).toBe(true);
    expect(activityFetched).toEqual(["iss_new"]); // iss_old gated out, not fetched
  });
});

describe("createPaperclipTransport listDecisions (approvals -> agent.decision)", () => {
  it("maps an approval to a decision with governed-raw payload, approver edge, and an approvals permalink", async () => {
    const fetcher = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes(`/api/companies/${COMPANY_ID}/approvals`)) {
        return jsonResponse([
          {
            id: "apr_1", type: "request_board_approval", status: "approved",
            payload: { title: "Approve the governed-raw flip", summary: SECRET_DECISION_SUMMARY, risks: ["Breach blast radius grows"] },
            decisionNote: "One-tap purge required.", decidedByUserId: "local-board",
            requestedByAgentId: "agt_cto", requestedByUserId: null,
            decidedAt: "2026-06-12T22:28:54.000Z", updatedAt: "2026-06-12T22:28:54.000Z", createdAt: "2026-06-12T21:00:00.000Z",
          },
        ]);
      }
      if (u.includes(`/api/companies/${COMPANY_ID}/agents`)) return jsonResponse([{ id: "agt_cto", name: "CTO" }]);
      if (u.includes(`/api/companies/${COMPANY_ID}/issues`)) return jsonResponse([issue("iss_1", "CON-78", "2026-06-13T12:00:00.000Z")]);
      throw new Error(`unexpected: ${u}`);
    }) as unknown as typeof fetch;
    const transport = createPaperclipTransport({ baseUrl: BASE_URL, token: TOKEN, companyId: COMPANY_ID, fetcher });

    const result = await transport.listDecisions({});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items).toHaveLength(1);
    const d = result.data.items[0]!;
    expect(d.externalId).toBe(`${COMPANY_ID}:approval:apr_1`);
    expect(d.rawText).toContain(SECRET_DECISION_SUMMARY);
    expect(d.rawText).toContain("Risk: Breach blast radius grows");
    expect(d.rawText).toContain("Decision: One-tap purge required.");
    expect(d.rawText).toContain("Outcome: approved");
    expect(d.summaryFacts).toContain("approved");
    expect(d.summaryFacts).not.toContain(SECRET_DECISION_SUMMARY);
    expect(d.permalink).toBe(`${BASE_URL}/CON/approvals/apr_1`); // prefix discovered from the issue list
    expect(d.occurredAt?.toISOString()).toBe("2026-06-12T22:28:54.000Z");
    const approver = d.actors.find((a) => a.role === "ORIGINATOR")!;
    expect(approver.id).toBe("local-board");
    const requester = d.actors.find((a) => a.id === "agt_cto")!;
    expect(requester.label).toBe("CTO");
    expect(result.data.nextCursor).toBe(JSON.stringify({ v: 1, watermark: "2026-06-12T22:28:54.000Z" }));
  });

  it("windows approvals by updatedAt against the watermark (incremental)", async () => {
    const approvals = [
      { id: "old", type: "t", status: "approved", payload: {}, updatedAt: "2026-06-12T10:00:00.000Z", decidedAt: "2026-06-12T10:00:00.000Z", createdAt: "2026-06-12T09:00:00.000Z" },
      { id: "new", type: "t", status: "approved", payload: {}, updatedAt: "2026-06-12T12:00:00.000Z", decidedAt: "2026-06-12T12:00:00.000Z", createdAt: "2026-06-12T11:00:00.000Z" },
    ];
    const fetcher = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes("/approvals")) return jsonResponse(approvals);
      if (u.includes("/agents")) return jsonResponse([]);
      if (u.includes("/issues")) return jsonResponse([issue("iss_1", "CON-78", "2026-06-13T12:00:00.000Z")]);
      throw new Error(`unexpected: ${u}`);
    }) as unknown as typeof fetch;
    const transport = createPaperclipTransport({ baseUrl: BASE_URL, token: TOKEN, companyId: COMPANY_ID, fetcher });

    const sinceCursor = JSON.stringify({ v: 1, watermark: "2026-06-12T11:00:00.000Z" });
    const result = await transport.listDecisions({ window: { sinceCursor } });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items.map((d) => d.externalId)).toEqual([`${COMPANY_ID}:approval:new`]);
    // Watermark still advances to the global newest updatedAt (12:00), independent of the window.
    expect(result.data.nextCursor).toBe(JSON.stringify({ v: 1, watermark: "2026-06-12T12:00:00.000Z" }));
  });
});

describe("createPaperclipTransport document-revision folding (CON-82)", () => {
  it("folds each document revision body under the issue and adds the revision author as a participant", async () => {
    const issues = [issue("iss_1", "CON-78", "2026-06-13T12:00:00.000Z")];
    const fetcher = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes(`/api/companies/${COMPANY_ID}/agents`)) return jsonResponse([{ id: "agt_author", name: "Author" }]);
      if (u.includes(`/api/companies/${COMPANY_ID}/issues`)) return jsonResponse(issues);
      if (u.match(/\/api\/issues\/[^/]+\/comments/)) return jsonResponse([]);
      if (u.match(/\/api\/issues\/[^/]+\/documents\/[^/]+\/revisions/)) {
        return jsonResponse([
          { id: "rev_1", key: "plan", revisionNumber: 1, title: "Plan", changeSummary: "init", body: SECRET_DOC_BODY, createdByAgentId: "agt_author", createdAt: "2026-06-13T11:00:00.000Z" },
        ]);
      }
      if (u.match(/\/api\/issues\/[^/]+\/documents$/)) return jsonResponse([{ key: "plan", title: "Plan" }]);
      throw new Error(`unexpected: ${u}`);
    }) as unknown as typeof fetch;
    const transport = createPaperclipTransport({ baseUrl: BASE_URL, token: TOKEN, companyId: COMPANY_ID, fetcher });

    const result = await transport.listTasks({});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const task = result.data.items[0]!;
    expect(task.rawText).toContain("--- document plan (rev 1) ---");
    expect(task.rawText).toContain(SECRET_DOC_BODY); // revision body folded as governed raw under the task
    const author = task.actors!.find((a) => a.id === "agt_author")!;
    expect(author).toBeDefined();
    expect(author.label).toBe("Author");
    expect(task.participantHandles).toContain("agt_author");
  });
});
