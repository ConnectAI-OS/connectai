// CON-31 + CON-42 BYO-token onboarding: per-provider validate-success / validate-failure coverage, plus
// the helper-level guarantee that an invalid credential is rejected BEFORE anything is vaulted or
// written to the database. These are fast unit tests: each provider's live validation ping is driven by
// an injected fetcher stub, so no Postgres container or network is needed. The DB upsert path is the
// same proven findFirst/update-or-create block as connect-granola / connect-github (covered there).

import { describe, expect, it, vi } from "vitest";
import {
  BYO_TOKEN_PROVIDERS,
  connectProviderWithToken,
  connectProviderWithCredentials,
} from "../../src/application/services/connections/connect-with-token.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

// Single-credential providers (a pasted token only). Each entry: the valid-token success body its
// validate ping treats as authenticated, the token to paste, and the exact vault payload expected.
const SINGLE_TOKEN_CASES: Array<{
  provider: keyof typeof BYO_TOKEN_PROVIDERS;
  successBody: unknown;
  token: string;
  expected: Record<string, unknown>;
}> = [
  {
    provider: "slack",
    successBody: { ok: true, team_id: "T123" },
    token: "xoxb-valid-token",
    expected: { provider: "slack", botToken: "xoxb-valid-token" },
  },
  {
    provider: "notion",
    successBody: { id: "bot_123", bot: { workspace_name: "Acme" } },
    token: "secret_valid_token",
    expected: { provider: "notion", accessToken: "secret_valid_token" },
  },
  {
    provider: "linear",
    successBody: { data: { viewer: { id: "usr_123" } } },
    token: "lin_api_valid_token",
    expected: { provider: "linear", apiKey: "lin_api_valid_token", authMode: "api_key" },
  },
  {
    provider: "stripe",
    successBody: { object: "balance", available: [] },
    token: "rk_test_valid_token",
    expected: { provider: "stripe", accessToken: "rk_test_valid_token" },
  },
  {
    provider: "intercom",
    successBody: { type: "admin", app: { id_code: "app_123" } },
    token: "intercom_valid_token",
    expected: { provider: "intercom", accessToken: "intercom_valid_token" },
  },
  {
    provider: "calendly",
    successBody: {
      resource: {
        uri: "https://api.calendly.com/users/u1",
        current_organization: "https://api.calendly.com/organizations/o1",
      },
    },
    token: "cal_valid_token",
    expected: { provider: "calendly", accessToken: "cal_valid_token" },
  },
  // CON-42: a HubSpot private-app token is a single pasted token, validated by a live deals ping, and
  // vaulted as `accessToken` (the connector's no-refresh mode keys off accessToken with no refreshToken).
  {
    provider: "hubspot",
    successBody: { results: [] },
    token: "pat-na1-valid-token",
    expected: { provider: "hubspot", accessToken: "pat-na1-valid-token" },
  },
];

describe("BYO_TOKEN_PROVIDERS.validate (single-token providers)", () => {
  for (const { provider, successBody, token, expected } of SINGLE_TOKEN_CASES) {
    it(`${provider}: a valid token validates and yields the vault payload`, async () => {
      const fetcher = vi.fn(async () => jsonResponse(successBody)) as unknown as typeof fetch;
      const result = await BYO_TOKEN_PROVIDERS[provider].validate({ creds: { token }, fetcher });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data).toEqual(expected);
      }
      expect(fetcher).toHaveBeenCalled();
    });

    it(`${provider}: an invalid token fails validation`, async () => {
      const fetcher = vi.fn(async () =>
        jsonResponse({ ok: false, error: "invalid_auth", message: "unauthorized" }, 401),
      ) as unknown as typeof fetch;
      const result = await BYO_TOKEN_PROVIDERS[provider].validate({
        creds: { token: "bogus-token" },
        fetcher,
      });
      expect(result.ok).toBe(false);
    });
  }

  it("slack: a user token (xoxp) is vaulted as userToken", async () => {
    const fetcher = vi.fn(async () =>
      jsonResponse({ ok: true, team_id: "T123" }),
    ) as unknown as typeof fetch;
    const result = await BYO_TOKEN_PROVIDERS.slack.validate({
      creds: { token: "xoxp-user-token" },
      fetcher,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data).toEqual({ provider: "slack", userToken: "xoxp-user-token" });
    }
  });
});

// CON-42 multi-field providers: Jira (Basic email:apiToken over the site base URL) and Zoom (S2S
// account_credentials minting). Their validate reads multiple creds and vaults authMode so the sync
// build path selects the matching auth shape.
describe("BYO_TOKEN_PROVIDERS.validate (Jira API token)", () => {
  const creds = {
    email: "ops@acme.com",
    apiToken: "jira-api-token",
    siteUrl: "https://acme.atlassian.net",
  };

  it("validates Basic auth against the site base URL and vaults authMode + site", async () => {
    const calls: string[] = [];
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(url);
      // api-token mode must call the site base URL (not the api.atlassian.com gateway) with Basic auth.
      const auth = (init?.headers as Record<string, string>)?.["authorization"] ?? "";
      expect(url).toBe("https://acme.atlassian.net/rest/api/3/myself");
      expect(auth.startsWith("Basic ")).toBe(true);
      return jsonResponse({ accountId: "acct-1" });
    }) as unknown as typeof fetch;

    const result = await BYO_TOKEN_PROVIDERS.jira.validate({ creds, fetcher });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data).toEqual({
        provider: "jira",
        authMode: "api_token",
        email: "ops@acme.com",
        apiToken: "jira-api-token",
        siteUrl: "https://acme.atlassian.net",
      });
    }
    expect(calls).toHaveLength(1);
  });

  it("rejects an invalid API token (401 from /myself)", async () => {
    const fetcher = vi.fn(async () =>
      jsonResponse({ errorMessages: ["Unauthorized"] }, 401),
    ) as unknown as typeof fetch;
    const result = await BYO_TOKEN_PROVIDERS.jira.validate({ creds, fetcher });
    expect(result.ok).toBe(false);
  });

  it("rejects a malformed site URL before any network call", async () => {
    const fetcher = vi.fn() as unknown as typeof fetch;
    const result = await BYO_TOKEN_PROVIDERS.jira.validate({
      creds: { ...creds, siteUrl: "not-a-url" },
      fetcher,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("JIRA_SITE_URL_INVALID");
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("BYO_TOKEN_PROVIDERS.validate (Zoom server-to-server)", () => {
  const creds = {
    accountId: "acct_zoom",
    clientId: "client_zoom",
    clientSecret: "secret_zoom",
  };

  it("mints an access token via account_credentials and vaults authMode s2s", async () => {
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toContain("/oauth/token");
      const auth = (init?.headers as Record<string, string>)?.["authorization"] ?? "";
      expect(auth.startsWith("Basic ")).toBe(true);
      expect(String(init?.body ?? "")).toContain("grant_type=account_credentials");
      return jsonResponse({ access_token: "zoom-access", expires_in: 3600 });
    }) as unknown as typeof fetch;

    const result = await BYO_TOKEN_PROVIDERS.zoom.validate({ creds, fetcher });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data).toEqual({
        provider: "zoom",
        authMode: "s2s",
        accountId: "acct_zoom",
        clientId: "client_zoom",
        clientSecret: "secret_zoom",
      });
    }
  });

  it("rejects bad S2S credentials (401 from the token endpoint)", async () => {
    const fetcher = vi.fn(async () =>
      jsonResponse({ reason: "Invalid client_id or client_secret" }, 401),
    ) as unknown as typeof fetch;
    const result = await BYO_TOKEN_PROVIDERS.zoom.validate({ creds, fetcher });
    expect(result.ok).toBe(false);
  });
});

// CON-78: Paperclip (multi-field: durable read token + base URL host-or-IP + companyId). validate pings
// the issue list GET (read-only by construction), normalizes the base URL to its origin, and vaults
// token + baseUrl + companyId. No refresh.
describe("BYO_TOKEN_PROVIDERS.validate (Paperclip read token)", () => {
  const creds = {
    token: "pk_read_valid_token",
    baseUrl: "http://100.116.156.44:3100/some/path",
    companyId: "cmp_acme",
  };

  it("pings the issue list with a GET, normalizes the base URL origin, and vaults token + baseUrl + companyId", async () => {
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("http://100.116.156.44:3100/api/companies/cmp_acme/issues?limit=1");
      expect((init?.method ?? "GET")).toBe("GET");
      const auth = (init?.headers as Record<string, string>)?.["authorization"] ?? "";
      expect(auth).toBe("Bearer pk_read_valid_token");
      return jsonResponse([{ id: "iss_1", identifier: "CON-1" }]);
    }) as unknown as typeof fetch;

    const result = await BYO_TOKEN_PROVIDERS.paperclip.validate({ creds, fetcher });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data).toEqual({
        provider: "paperclip",
        token: "pk_read_valid_token",
        baseUrl: "http://100.116.156.44:3100",
        companyId: "cmp_acme",
      });
    }
  });

  it("rejects an invalid token (401 from the issue list)", async () => {
    const fetcher = vi.fn(async () => jsonResponse({ error: "unauthorized" }, 401)) as unknown as typeof fetch;
    const result = await BYO_TOKEN_PROVIDERS.paperclip.validate({ creds, fetcher });
    expect(result.ok).toBe(false);
  });

  it("rejects a non-URL base URL before any ping", async () => {
    const fetcher = vi.fn() as unknown as typeof fetch;
    const result = await BYO_TOKEN_PROVIDERS.paperclip.validate({
      creds: { token: "t", baseUrl: "not-a-url", companyId: "cmp_acme" },
      fetcher,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("PAPERCLIP_BASE_URL_INVALID");
    expect(fetcher).not.toHaveBeenCalled();
  });

  // CON-99 BUG-2: a well-formed but unreachable base URL (the ping's fetch throws / times out) is a
  // base-URL problem, not a credential problem. validate must return the distinct, helpful
  // PAPERCLIP_BASE_URL_UNREACHABLE (502) naming the URL, NOT a generic token-invalid / 500.
  it("classifies an unreachable base URL distinctly (not a credential error)", async () => {
    const fetcher = vi.fn(async () => {
      throw new TypeError("fetch failed"); // ECONNREFUSED / DNS failure surfaces as a thrown fetch
    }) as unknown as typeof fetch;
    const result = await BYO_TOKEN_PROVIDERS.paperclip.validate({
      creds: { token: "t", baseUrl: "http://100.116.156.44:9999", companyId: "cmp_acme" },
      fetcher,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("PAPERCLIP_BASE_URL_UNREACHABLE");
      expect(result.error.statusHint).toBe(502);
      expect(result.error.message).toContain("http://100.116.156.44:9999");
    }
  });
});

describe("connect helper (validate-before-vault ordering)", () => {
  // A prisma proxy that throws on ANY property access, proving no DB write is attempted on the
  // invalid-credential path (the function must return before runWithWorkspace).
  const explodingPrisma = new Proxy(
    {},
    {
      get() {
        throw new Error("prisma must not be touched when the credential is invalid");
      },
    },
  ) as never;

  it("rejects an invalid token without vaulting or writing to the database", async () => {
    const fetcher = vi.fn(async () =>
      jsonResponse({ ok: false, error: "invalid_auth" }, 401),
    ) as unknown as typeof fetch;
    const saveCredentialFn = vi.fn();

    const result = await connectProviderWithToken(explodingPrisma, {
      workspaceId: "ws_1",
      provider: "slack",
      token: "bogus",
      fetcher,
      saveCredentialFn: saveCredentialFn as never,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("SLACK_TOKEN_INVALID");
    }
    expect(saveCredentialFn).not.toHaveBeenCalled();
  });

  it("rejects an empty token before any validation ping", async () => {
    const fetcher = vi.fn() as unknown as typeof fetch;
    const result = await connectProviderWithToken(explodingPrisma, {
      workspaceId: "ws_1",
      provider: "notion",
      token: "   ",
      fetcher,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("BYO_TOKEN_REQUIRED");
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rejects a Jira credential missing a required field before any ping", async () => {
    const fetcher = vi.fn() as unknown as typeof fetch;
    const saveCredentialFn = vi.fn();
    const result = await connectProviderWithCredentials(explodingPrisma, {
      workspaceId: "ws_1",
      provider: "jira",
      credentials: { email: "ops@acme.com", apiToken: "jira-api-token" }, // siteUrl missing
      fetcher,
      saveCredentialFn: saveCredentialFn as never,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("BYO_TOKEN_REQUIRED");
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(saveCredentialFn).not.toHaveBeenCalled();
  });

  it("rejects invalid Zoom S2S creds without vaulting", async () => {
    const fetcher = vi.fn(async () => jsonResponse({ reason: "bad" }, 401)) as unknown as typeof fetch;
    const saveCredentialFn = vi.fn();
    const result = await connectProviderWithCredentials(explodingPrisma, {
      workspaceId: "ws_1",
      provider: "zoom",
      credentials: { accountId: "a", clientId: "c", clientSecret: "s" },
      fetcher,
      saveCredentialFn: saveCredentialFn as never,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("ZOOM_TOKEN_INVALID");
    }
    expect(saveCredentialFn).not.toHaveBeenCalled();
  });
});

// CON-99: the operator-facing status/code contract the console card depends on. A third-party
// credential rejection must NOT surface as HTTP 401 (the console's global re-auth interceptor treats
// any 401 as session expiry and redirects to /login, hijacking the inline card error); and a bad base
// URL must surface a distinct, non-401, non-500 classified error so the card renders it inline.
describe("connect helper (CON-99 console-card error contract)", () => {
  const explodingPrisma = new Proxy(
    {},
    {
      get() {
        throw new Error("prisma must not be touched when the credential is invalid");
      },
    },
  ) as never;

  const creds = { token: "bad", baseUrl: "http://100.116.156.44:3100", companyId: "cmp_acme" };

  it("BUG-1: clamps an upstream 401 token rejection to 422 (never 401, no /login redirect)", async () => {
    // The Paperclip control-plane ping returns 401 for a bad read token; that upstream 401 must be
    // clamped so the route status is 422, not 401.
    const fetcher = vi.fn(async () => jsonResponse({ error: "unauthorized" }, 401)) as unknown as typeof fetch;
    const result = await connectProviderWithCredentials(explodingPrisma, {
      workspaceId: "ws_1",
      provider: "paperclip",
      credentials: creds,
      fetcher,
      saveCredentialFn: vi.fn() as never,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("PAPERCLIP_TOKEN_INVALID");
      expect(result.error.statusHint).toBe(422);
      expect(result.error.statusHint).not.toBe(401);
    }
  });

  it("BUG-2: passes through an unreachable base URL as a classified 502 (not a generic token error / 500)", async () => {
    const fetcher = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const result = await connectProviderWithCredentials(explodingPrisma, {
      workspaceId: "ws_1",
      provider: "paperclip",
      credentials: { ...creds, baseUrl: "http://100.116.156.44:9999" },
      fetcher,
      saveCredentialFn: vi.fn() as never,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("PAPERCLIP_BASE_URL_UNREACHABLE");
      expect(result.error.statusHint).toBe(502);
      expect(result.error.message).toContain("http://100.116.156.44:9999");
    }
  });
});
