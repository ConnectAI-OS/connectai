import { describe, expect, it } from "vitest";
import { createJiraTransport } from "../jira/transport.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function issue(id: string, key: string, updated: string): Record<string, unknown> {
  return {
    id,
    key,
    fields: {
      summary: `Fixture ${key}`,
      updated,
      created: updated,
      status: { statusCategory: { key: "indeterminate" } },
      priority: { name: "High" },
      issuetype: { name: "Bug" },
      labels: [],
    },
  };
}

describe("createJiraTransport cursoring", () => {
  it("preserves provider page token when a local limit caps issues in the same updated minute", async () => {
    const searchBodies: Record<string, unknown>[] = [];
    const fetcher = (async (url: string, init?: RequestInit) => {
      if (url.includes("/rest/api/3/search/jql")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        searchBodies.push(body);
        if (body["nextPageToken"] === "page-2") {
          return jsonResponse({
            issues: [issue("1002", "PAY-2", "2026-06-03T15:30:50.000+0000")],
            isLast: true,
          });
        }
        return jsonResponse({
          issues: [issue("1001", "PAY-1", "2026-06-03T15:30:45.000+0000")],
          nextPageToken: "page-2",
          isLast: false,
        });
      }
      if (url.includes("/comment")) {
        return jsonResponse({ comments: [], total: 0, startAt: 0, maxResults: 100 });
      }
      return jsonResponse({ accountId: "acct-1" });
    }) as unknown as typeof fetch;

    const client = createJiraTransport({
      accessToken: "fixture-token",
      cloudId: "cloud-1",
      fetcher,
    });

    const first = await client.listIssues({
      window: { after: new Date("2026-06-03T15:29:00.000Z"), limit: 1 },
    });
    expect(first.ok).toBe(true);
    expect(first.ok && first.data.items.map((item) => item.issueKey)).toEqual(["PAY-1"]);
    expect(first.ok && first.data.nextCursor).toContain("\"nextPageToken\":\"page-2\"");

    const second = await client.listIssues({
      window: { sinceCursor: first.ok ? first.data.nextCursor : undefined, limit: 1 },
    });
    expect(second.ok).toBe(true);
    expect(second.ok && second.data.items.map((item) => item.issueKey)).toEqual(["PAY-2"]);

    const third = await client.listIssues({
      window: { sinceCursor: second.ok ? second.data.nextCursor : undefined, limit: 1 },
    });
    expect(third.ok).toBe(true);
    expect(third.ok && third.data.items.map((item) => item.issueKey)).toEqual([]);

    expect(searchBodies).toHaveLength(4);
    expect(searchBodies[0]?.["maxResults"]).toBe(1);
    expect(searchBodies[1]?.["maxResults"]).toBe(1);
    expect(searchBodies[2]?.["maxResults"]).toBe(1);
    expect(searchBodies[3]?.["maxResults"]).toBe(1);
    expect(searchBodies[1]?.["nextPageToken"]).toBe("page-2");
    expect(searchBodies[1]?.["jql"]).toBe(searchBodies[0]?.["jql"]);
    expect(searchBodies[2]?.["nextPageToken"]).toBeUndefined();
    expect(searchBodies[3]?.["nextPageToken"]).toBe("page-2");
  });
});
