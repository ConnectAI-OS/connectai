import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ok } from "@connectai/result";
import {
  createGitHubAppJwt,
  createGitHubInstallationAccessToken,
} from "../github/app-auth.js";
import { createGitHubTransport } from "../github/transport.js";

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: {
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

function privateKeyPem(): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return privateKey.export({ type: "pkcs1", format: "pem" }).toString();
}

describe("GitHub App auth", () => {
  it("signs a GitHub App JWT without persisting token material", () => {
    const jwt = createGitHubAppJwt({
      appId: "12345",
      privateKey: privateKeyPem(),
      now: new Date("2026-06-04T12:00:00.000Z"),
    });

    expect(jwt.ok).toBe(true);
    if (!jwt.ok) return;
    const parts = jwt.data.split(".");
    expect(parts).toHaveLength(3);
    const payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8"));
    expect(payload).toEqual({
      iat: 1780574340,
      exp: 1780574940,
      iss: "12345",
    });
  });

  it("exchanges a GitHub App JWT for an installation token", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return jsonResponse({
        token: "installation-token",
        expires_at: "2026-06-04T13:00:00.000Z",
        permissions: { issues: "read", pull_requests: "read" },
      });
    };

    const token = await createGitHubInstallationAccessToken({
      installationId: "98765",
      credentials: {
        appId: "12345",
        privateKey: privateKeyPem(),
        apiBase: "https://api.github.test",
        apiVersion: "2026-03-10",
      },
      fetcher,
    });

    expect(token.ok).toBe(true);
    if (!token.ok) return;
    expect(token.data.token).toBe("installation-token");
    expect(calls[0]?.url).toBe(
      "https://api.github.test/app/installations/98765/access_tokens",
    );
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.headers).toMatchObject({
      accept: "application/vnd.github+json",
      "content-type": "application/json",
      "x-github-api-version": "2026-03-10",
    });
    expect(String(calls[0]?.init?.body)).toContain('"pull_requests":"read"');
  });

  it("classifies GitHub App token endpoint rate limits as transient", async () => {
    const token = await createGitHubInstallationAccessToken({
      installationId: "98765",
      credentials: {
        appId: "12345",
        privateKey: privateKeyPem(),
        apiBase: "https://api.github.test",
        apiVersion: "2026-03-10",
      },
      fetcher: async () =>
        jsonResponse(
          { message: "rate limited" },
          { status: 403, headers: { "x-ratelimit-remaining": "0" } },
        ),
    });

    expect(token.ok).toBe(false);
    if (token.ok) return;
    expect(token.error.code).toBe("GITHUB_RATE_LIMITED");
  });

  it("classifies GitHub App token endpoint secondary rate limits as transient", async () => {
    const token = await createGitHubInstallationAccessToken({
      installationId: "98765",
      credentials: {
        appId: "12345",
        privateKey: privateKeyPem(),
        apiBase: "https://api.github.test",
        apiVersion: "2026-03-10",
      },
      fetcher: async () =>
        jsonResponse(
          { message: "You have exceeded a secondary rate limit. Please retry later." },
          { status: 403, headers: { "retry-after": "60" } },
        ),
    });

    expect(token.ok).toBe(false);
    if (token.ok) return;
    expect(token.error.code).toBe("GITHUB_RATE_LIMITED");
  });
});

describe("GitHub transport", () => {
  it("uses user repository listing for GitHub OAuth tokens", async () => {
    const seenPaths: string[] = [];
    const fetcher: typeof fetch = async (url, init) => {
      const parsed = new URL(String(url));
      seenPaths.push(`${parsed.pathname}?${parsed.searchParams.toString()}`);
      expect(init?.headers).toMatchObject({
        accept: "application/vnd.github+json",
        authorization: "Bearer oauth-token",
      });

      if (parsed.pathname === "/user/repos") {
        return jsonResponse([
          {
            id: 1,
            node_id: "R_repo_node",
            full_name: "octo/repo",
            archived: false,
            disabled: false,
          },
        ]);
      }
      if (parsed.pathname === "/repos/octo/repo/issues") {
        return jsonResponse([]);
      }
      if (parsed.pathname === "/repos/octo/repo/pulls") {
        return jsonResponse([]);
      }
      return jsonResponse({ message: "not found" }, { status: 404 });
    };

    const client = createGitHubTransport({
      getInstallationToken: async () => ok("oauth-token"),
      fetcher,
      options: {
        apiBase: "https://api.github.test",
        pageLimit: 1,
        maxRepositories: 1,
        repositorySource: "user",
      },
    });

    const probe = await client.probe();
    expect(probe.ok).toBe(true);
    if (!probe.ok) return;
    expect(probe.data).toBe("github-user");

    const listed = await client.listItems({});
    expect(listed.ok).toBe(true);
    expect(seenPaths).toContain("/user/repos?per_page=1&page=1&sort=updated&direction=desc&affiliation=owner%2Ccollaborator%2Corganization_member");
    expect(seenPaths).not.toContain("/installation/repositories?per_page=1&page=1");
  });

  it("lists issue.item records and ranks issues and pull requests globally", async () => {
    const seenPaths: string[] = [];
    const fetcher: typeof fetch = async (url, init) => {
      const parsed = new URL(String(url));
      seenPaths.push(`${parsed.pathname}?${parsed.searchParams.toString()}`);
      expect(init?.headers).toMatchObject({
        accept: "application/vnd.github+json",
        authorization: "Bearer installation-token",
      });

      if (parsed.pathname === "/installation/repositories") {
        return jsonResponse({
          repositories: [
            {
              id: 1,
              node_id: "R_repo_node",
              full_name: "octo/repo",
              archived: false,
              disabled: false,
            },
          ],
        });
      }
      if (parsed.pathname === "/repos/octo/repo/issues") {
        return jsonResponse([
          {
            id: 42,
            node_id: "I_issue_node",
            number: 42,
            state: "open",
            title: "raw issue title",
            body: "raw issue body",
            html_url: "https://github.com/octo/repo/issues/42",
            created_at: "2026-06-01T10:00:00.000Z",
            updated_at: "2026-06-01T10:00:00.000Z",
            comments: 2,
            labels: [{ id: 1 }],
            user: { node_id: "U_issue_author" },
            assignees: [{ node_id: "U_issue_assignee" }],
          },
        ]);
      }
      if (parsed.pathname === "/repos/octo/repo/pulls") {
        return jsonResponse([
          {
            id: 77,
            node_id: "PR_node",
            number: 77,
            state: "open",
            title: "raw pull title",
            body: "raw pull body",
            html_url: "https://github.com/octo/repo/pull/77",
            created_at: "2026-06-02T10:00:00.000Z",
            updated_at: "2026-06-03T10:00:00.000Z",
            comments: 1,
            review_comments: 3,
            commits: 4,
            additions: 90,
            deletions: 7,
            changed_files: 5,
            requested_reviewers: [{ node_id: "U_reviewer" }],
            user: { node_id: "U_pr_author" },
          },
        ]);
      }
      return jsonResponse({ message: "not found" }, { status: 404 });
    };

    const client = createGitHubTransport({
      getInstallationToken: async () => ok("installation-token"),
      fetcher,
      options: { apiBase: "https://api.github.test", pageLimit: 1, maxRepositories: 1 },
    });

    const listed = await client.listItems({ window: { limit: 1 } });

    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.data.items).toHaveLength(1);
    expect(listed.data.items[0]?.externalId).toBe("PR_node");
    expect(listed.data.items[0]?.signals.itemType).toBe("pull_request");
    // The transport itself assembles the durable raw substrate (title + body) on
    // rawText: exercise the REAL assembler, not an injected value (this is the
    // raw-extraction code the connector then token-windows onto rawChunks). The
    // assembled raw must carry the planted PR title AND body verbatim, and NOTHING
    // else (no html_url, no node ids, no login handles).
    const prRaw = listed.data.items[0]?.rawText ?? "";
    expect(prRaw).toContain("raw pull title");
    expect(prRaw).toContain("raw pull body");
    expect(prRaw).not.toContain("https://github.com");
    expect(prRaw).not.toContain("PR_node");
    expect(prRaw).not.toContain("U_pr_author");
    const cursor = JSON.parse(listed.data.nextCursor ?? "{}") as {
      highWatermark?: string;
      seenIds?: string[];
    };
    expect(cursor.highWatermark).toBe("2026-06-03T10:00:00.000Z");
    expect(cursor.seenIds).toEqual(["PR_node"]);
    expect(seenPaths).toContain("".concat(
      "/repos/octo/repo/issues?state=all&sort=updated&direction=desc&per_page=1&page=1",
    ));
    expect(seenPaths).toContain("".concat(
      "/repos/octo/repo/pulls?state=all&sort=updated&direction=desc&per_page=1&page=1",
    ));
  });

  it("assembles issue rawText from title + body and leaves it empty when both are absent", async () => {
    const fetcher: typeof fetch = async (url) => {
      const parsed = new URL(String(url));
      if (parsed.pathname === "/installation/repositories") {
        return jsonResponse({
          repositories: [
            { id: 1, node_id: "R_repo_node", full_name: "octo/repo", archived: false, disabled: false },
          ],
        });
      }
      if (parsed.pathname === "/repos/octo/repo/issues") {
        return jsonResponse([
          {
            id: 1,
            node_id: "I_with_text",
            number: 1,
            state: "open",
            title: "planted issue title",
            body: "planted issue body",
            html_url: "https://github.com/octo/repo/issues/1",
            created_at: "2026-06-01T10:00:00.000Z",
            updated_at: "2026-06-01T10:00:00.000Z",
            comments: 0,
            labels: [],
            user: { node_id: "U_issue_author" },
          },
          {
            // A bodiless, titleless issue: the real assembler must yield empty raw
            // text so the connector emits an empty rawChunks array for it.
            id: 2,
            node_id: "I_empty",
            number: 2,
            state: "open",
            title: null,
            body: null,
            html_url: "https://github.com/octo/repo/issues/2",
            created_at: "2026-06-01T09:00:00.000Z",
            updated_at: "2026-06-01T09:00:00.000Z",
            comments: 0,
            labels: [],
            user: { node_id: "U_issue_author" },
          },
        ]);
      }
      if (parsed.pathname === "/repos/octo/repo/pulls") {
        return jsonResponse([]);
      }
      return jsonResponse({ message: "not found" }, { status: 404 });
    };

    const client = createGitHubTransport({
      getInstallationToken: async () => ok("installation-token"),
      fetcher,
      options: { apiBase: "https://api.github.test", pageLimit: 100, maxRepositories: 1 },
    });

    const listed = await client.listItems({});
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;

    const withText = listed.data.items.find((i) => i.externalId === "I_with_text");
    expect(withText?.rawText).toContain("planted issue title");
    expect(withText?.rawText).toContain("planted issue body");
    expect(withText?.rawText).not.toContain("https://github.com");
    expect(withText?.rawText).not.toContain("U_issue_author");

    const empty = listed.data.items.find((i) => i.externalId === "I_empty");
    expect(empty?.rawText).toBe("");
  });

  it("drains capped reads before advancing the high watermark", async () => {
    const fetcher: typeof fetch = async (url) => {
      const parsed = new URL(String(url));

      if (parsed.pathname === "/installation/repositories") {
        return jsonResponse({
          repositories: [
            {
              id: 1,
              node_id: "R_repo_node",
              full_name: "octo/repo",
              archived: false,
              disabled: false,
            },
          ],
        });
      }
      if (parsed.pathname === "/repos/octo/repo/issues") {
        return jsonResponse([
          {
            id: 42,
            node_id: "I_newer",
            number: 42,
            state: "open",
            title: "newer raw issue title",
            body: "newer raw issue body",
            html_url: "https://github.com/octo/repo/issues/42",
            created_at: "2026-06-03T10:00:00.000Z",
            updated_at: "2026-06-03T10:00:00.000Z",
            comments: 0,
            labels: [],
            user: { node_id: "U_issue_author" },
          },
          {
            id: 43,
            node_id: "I_older",
            number: 43,
            state: "open",
            title: "older raw issue title",
            body: "older raw issue body",
            html_url: "https://github.com/octo/repo/issues/43",
            created_at: "2026-06-02T10:00:00.000Z",
            updated_at: "2026-06-02T10:00:00.000Z",
            comments: 0,
            labels: [],
            user: { node_id: "U_issue_author" },
          },
        ]);
      }
      if (parsed.pathname === "/repos/octo/repo/pulls") {
        return jsonResponse([]);
      }
      return jsonResponse({ message: "not found" }, { status: 404 });
    };

    const client = createGitHubTransport({
      getInstallationToken: async () => ok("installation-token"),
      fetcher,
      options: { apiBase: "https://api.github.test", pageLimit: 100, maxRepositories: 1 },
    });

    const first = await client.listItems({
      window: { after: new Date("2026-06-01T00:00:00.000Z"), limit: 1 },
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.data.items.map((item) => item.externalId)).toEqual(["I_newer"]);

    const second = await client.listItems({
      window: { sinceCursor: first.data.nextCursor, limit: 1 },
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.data.items.map((item) => item.externalId)).toEqual(["I_older"]);
    expect(second.data.nextCursor).toBe("2026-06-03T10:00:00.000Z");
  });

  it("classifies GitHub REST secondary rate limits as transient", async () => {
    const client = createGitHubTransport({
      getInstallationToken: async () => ok("installation-token"),
      options: { apiBase: "https://api.github.test", pageLimit: 1, maxRepositories: 1 },
      fetcher: async () =>
        jsonResponse(
          { message: "You have exceeded a secondary rate limit. Please retry later." },
          { status: 403, headers: { "retry-after": "60" } },
        ),
    });

    const probe = await client.probe();

    expect(probe.ok).toBe(false);
    if (probe.ok) return;
    expect(probe.error.code).toBe("GITHUB_RATE_LIMITED");
  });
});
