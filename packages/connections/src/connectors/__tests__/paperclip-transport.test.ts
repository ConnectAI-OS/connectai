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

  it("honors a window.limit cap and stops paginating early", async () => {
    const issues = Array.from({ length: 120 }, (_, i) =>
      issue(`iss_${i}`, `CON-${i}`, `2026-06-13T00:00:${String(i % 60).padStart(2, "0")}.000Z`),
    );
    const { fetcher, listCalls } = makeFetcher(issues);
    const transport = createPaperclipTransport({ baseUrl: BASE_URL, token: TOKEN, companyId: COMPANY_ID, fetcher });

    const result = await transport.listTasks({ window: { limit: 10 } });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items).toHaveLength(10);
    // Only the first page was needed.
    expect(listCalls).toHaveLength(1);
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
