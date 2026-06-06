import { describe, expect, it } from "vitest";
import { createLinearTransport } from "../linear/transport.js";

// The GraphQL request body the transport POSTs: { query, variables }. variables is the only field the
// assertions read, so it is typed loosely as a record (avoids `any` while staying fixture-flexible).
type GraphQLRequestBody = { query: string; variables: Record<string, unknown> };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("createLinearTransport", () => {
  it("lists updated issues with comments/context and returns an updatedAt watermark", async () => {
    const requests: Array<{ url: string; init: RequestInit; body: GraphQLRequestBody }> = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as GraphQLRequestBody;
      requests.push({ url, init, body });
      return jsonResponse({
        data: {
          issues: {
            nodes: [
              {
                id: "issue_1",
                identifier: "ENG-101",
                title: "Raw private blocker title",
                description: "Raw issue description that must not persist.",
                createdAt: "2026-06-01T10:00:00.000Z",
                updatedAt: "2026-06-02T12:30:00.000Z",
                url: "https://linear.app/acme/issue/ENG-101/raw-private-blocker-title",
                priority: 1,
                priorityLabel: "Urgent",
                estimate: 5,
                creator: { id: "usr_creator" },
                assignee: { id: "usr_assignee" },
                team: { id: "team_eng" },
                state: { id: "state_started", type: "started" },
                project: { id: "project_payments", status: { type: "started" } },
                cycle: { id: "cycle_42", number: 42 },
                labels: { nodes: [{ name: "private-escalation" }] },
                comments: {
                  nodes: [
                    {
                      body: "Raw comment from a teammate.",
                      user: { id: "usr_commenter" },
                      externalUser: null,
                    },
                  ],
                },
              },
            ],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      });
    }) as unknown as typeof fetch;

    const client = createLinearTransport({ accessToken: "lin-oauth-token", fetcher });
    const result = await client.listIssues({
      window: {
        after: new Date("2026-06-01T00:00:00.000Z"),
        before: new Date("2026-06-03T00:00:00.000Z"),
        limit: 2,
      },
    });

    expect(result.ok).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("https://api.linear.app/graphql");
    expect((requests[0]!.init.headers as Record<string, string>).authorization).toBe(
      "Bearer lin-oauth-token",
    );
    expect(requests[0]!.body.variables).toMatchObject({
      first: 2,
      after: null,
      filter: {
        updatedAt: {
          gte: "2026-06-01T00:00:00.000Z",
          lte: "2026-06-03T00:00:00.000Z",
        },
      },
    });
    if (result.ok) {
      expect(result.data.nextCursor).toBe("2026-06-02T12:30:00.000Z");
      expect(result.data.items).toHaveLength(1);
      expect(result.data.items[0]).toMatchObject({
        externalId: "issue_1",
        identifier: "ENG-101",
        rawTitle: "Raw private blocker title",
        rawDescription: "Raw issue description that must not persist.",
        rawComments: ["Raw comment from a teammate."],
        rawContext: {
          priority: 1,
          priorityLabel: "Urgent",
          estimate: 5,
          stateType: "started",
          stateId: "state_started",
          projectId: "project_payments",
          projectState: "started",
          cycleId: "cycle_42",
          cycleNumber: 42,
          teamId: "team_eng",
          labelNames: ["private-escalation"],
        },
        participantHandles: ["usr_creator", "usr_assignee", "usr_commenter"],
        permalink: "https://linear.app/acme/issue/ENG-101/raw-private-blocker-title",
      });
    }
  });

  it("uses sinceCursor as an exclusive updatedAt lower bound", async () => {
    let variables: Record<string, unknown> | null = null;
    const fetcher = (async (_url: string, init: RequestInit) => {
      variables = (JSON.parse(String(init.body)) as GraphQLRequestBody).variables;
      return jsonResponse({
        data: {
          issues: {
            nodes: [],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      });
    }) as unknown as typeof fetch;

    const client = createLinearTransport({ accessToken: "lin-oauth-token", fetcher });
    const result = await client.listIssues({
      window: { sinceCursor: "2026-06-02T12:30:00.000Z" },
    });

    expect(result.ok).toBe(true);
    expect(variables).not.toBeNull();
    expect(variables!.filter).toEqual({
      updatedAt: { gt: "2026-06-02T12:30:00.000Z" },
    });
  });

  it("maps auth and rate-limit errors to stable AppResult codes", async () => {
    const unauthorized = createLinearTransport({
      accessToken: "bad-token",
      fetcher: (async () => jsonResponse({ errors: [{ message: "Unauthorized" }] }, 401)) as unknown as typeof fetch,
    });
    const authResult = await unauthorized.viewer();
    expect(authResult.ok).toBe(false);
    if (!authResult.ok) expect(authResult.error.code).toBe("LINEAR_UNAUTHORIZED");

    const rateLimited = createLinearTransport({
      accessToken: "limited-token",
      fetcher: (async () =>
        jsonResponse({
          errors: [{ message: "Rate limited", extensions: { code: "RATELIMITED" } }],
        })) as unknown as typeof fetch,
    });
    const limitedResult = await rateLimited.listIssues({});
    expect(limitedResult.ok).toBe(false);
    if (!limitedResult.ok) expect(limitedResult.error.code).toBe("LINEAR_RATELIMITED");
  });
});
