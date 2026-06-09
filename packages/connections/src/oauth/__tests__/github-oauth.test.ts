import { describe, expect, it } from "vitest";

import { exchangeGitHubCode } from "../token-exchange.js";
import { getOAuthConfig } from "../platforms.js";

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: {
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

describe("GitHub OAuth", () => {
  it("registers GitHub as a standard OAuth provider", () => {
    const config = getOAuthConfig("github");

    expect(config).toMatchObject({
      provider: "github",
      authorizationUrl: "https://github.com/login/oauth/authorize",
      tokenUrl: "https://github.com/login/oauth/access_token",
      clientIdEnv: "GITHUB_CLIENT_ID",
      clientSecretEnv: "GITHUB_CLIENT_SECRET",
    });
    expect(config?.scopes).toEqual(["repo", "read:org"]);
  });

  it("exchanges a GitHub OAuth code and resolves the connected user identity", async () => {
    process.env["GITHUB_CLIENT_ID"] = "github-client-id";
    process.env["GITHUB_CLIENT_SECRET"] = "github-client-secret";
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url) === "https://github.com/login/oauth/access_token") {
        return jsonResponse({
          access_token: "github-access-token",
          scope: "repo,read:org",
          token_type: "bearer",
        });
      }
      if (String(url) === "https://api.github.com/user") {
        return jsonResponse({
          id: 12345,
          login: "octocat",
          html_url: "https://github.com/octocat",
          name: "The Octocat",
        });
      }
      return jsonResponse({ message: "not found" }, { status: 404 });
    };

    const result = await exchangeGitHubCode({
      code: "github-code",
      redirectUri: "https://api.connai.dev/oauth/github/callback",
      fetcher,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toEqual({
      accessToken: "github-access-token",
      userId: "12345",
      login: "octocat",
      accountUrl: "https://github.com/octocat",
      displayName: "The Octocat",
      scopes: ["repo", "read:org"],
    });
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.headers).toMatchObject({
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
    });
    expect(String(calls[0]?.init?.body)).toContain("client_id=github-client-id");
    expect(calls[1]?.init?.headers).toMatchObject({
      accept: "application/vnd.github+json",
      authorization: "Bearer github-access-token",
    });
  });
});
