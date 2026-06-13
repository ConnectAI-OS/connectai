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

describe("createJiraTransport ADF-to-text rawText assembly", () => {
  it("flattens summary + nested ADF description (paragraphs, code block, list) + comment bodies into rawText, and keeps account ids and media URLs out", async () => {
    const ACCOUNT_ID = "5b10a2844c20165700ddd444";
    const COMMENT_AUTHOR = "5b10a2844c20165700eee555";
    const MEDIA_URL = "https://secure.example/attachment/secret-token-9f3a/image.png";
    const MEDIA_ID = "media-uuid-0001";

    const description = {
      type: "doc",
      version: 1,
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Checkout fails at the payment step." }] },
        {
          type: "codeBlock",
          attrs: { language: "js" },
          content: [{ type: "text", text: "const r = pay(); // returns 500" }],
        },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "Repro on staging" }] }],
            },
          ],
        },
        // A media node carries a URL + id in attrs, never in a text node. It must NOT reach rawText.
        {
          type: "mediaSingle",
          content: [{ type: "media", attrs: { type: "external", url: MEDIA_URL, id: MEDIA_ID } }],
        },
      ],
    };

    const fetcher = (async (url: string) => {
      if (url.includes("/rest/api/3/search/jql")) {
        return jsonResponse({
          issues: [
            {
              id: "2001",
              key: "PAY-9",
              fields: {
                summary: "Payment gateway 500 on checkout",
                description,
                updated: "2026-06-03T15:30:45.000+0000",
                created: "2026-06-03T15:30:45.000+0000",
                status: { statusCategory: { key: "indeterminate" } },
                priority: { name: "High" },
                issuetype: { name: "Bug" },
                labels: [],
                assignee: { accountId: ACCOUNT_ID, displayName: "Dana Park" },
              },
            },
          ],
          isLast: true,
        });
      }
      if (url.includes("/comment")) {
        return jsonResponse({
          comments: [
            {
              author: { accountId: COMMENT_AUTHOR, displayName: "Evan Rao" },
              body: {
                type: "doc",
                version: 1,
                content: [
                  { type: "paragraph", content: [{ type: "text", text: "Freezing rollout until the gateway test passes." }] },
                ],
              },
            },
          ],
          total: 1,
          startAt: 0,
          maxResults: 100,
        });
      }
      return jsonResponse({ accountId: "acct-1" });
    }) as unknown as typeof fetch;

    const client = createJiraTransport({
      auth: { mode: "oauth", accessToken: "t", cloudId: "cloud-1" },
      fetcher,
    });
    const res = await client.listIssues({ window: { after: new Date("2026-06-03T15:00:00.000Z") } });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const item = res.data.items[0]!;

    // Summary, every ADF text node (across paragraph, code block, nested list), and the comment body
    // all land in rawText, in order, with no drops.
    expect(item.rawText).toContain("Payment gateway 500 on checkout");
    expect(item.rawText).toContain("Checkout fails at the payment step.");
    expect(item.rawText).toContain("const r = pay(); // returns 500");
    expect(item.rawText).toContain("Repro on staging");
    expect(item.rawText).toContain("Freezing rollout until the gateway test passes.");

    // Account ids ride only on the opaque participant handles, never in rawText.
    expect(item.rawText).not.toContain(ACCOUNT_ID);
    expect(item.rawText).not.toContain(COMMENT_AUTHOR);
    expect(item.participantHandles).toContain(ACCOUNT_ID);
    expect(item.participantHandles).toContain(COMMENT_AUTHOR);

    // Media URL + id live in ADF attrs, not text nodes: the walker never extracts them.
    expect(item.rawText).not.toContain(MEDIA_URL);
    expect(item.rawText).not.toContain(MEDIA_ID);
    expect(item.rawText).not.toContain("secret-token-9f3a");
  });
});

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
      auth: { mode: "oauth", accessToken: "fixture-token", cloudId: "cloud-1" },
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
