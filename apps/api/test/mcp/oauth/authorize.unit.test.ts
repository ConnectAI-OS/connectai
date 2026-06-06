// validateAuthorizeParams + renderConsentHtml: the pure core of the authorize flow.

import { describe, expect, it } from "vitest";
import {
  validateAuthorizeParams,
  renderConsentHtml,
  type AuthorizeParams,
} from "../../../src/routes/mcp/oauth/authorize.js";

const RESOURCE = "https://connai.dev/mcp";
const client = {
  clientId: "mcp_abc",
  clientName: "Claude Desktop",
  redirectUris: ["https://claude.ai/cb", "http://localhost:6274/cb"],
  grantTypes: ["authorization_code", "refresh_token"],
};

function base(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    response_type: "code",
    client_id: "mcp_abc",
    redirect_uri: "https://claude.ai/cb",
    code_challenge: "abc123",
    code_challenge_method: "S256",
    resource: RESOURCE,
    scope: "mcp:bank.read",
    state: "xyz",
    ...overrides,
  };
}

describe("validateAuthorizeParams", () => {
  it("accepts a well-formed request", () => {
    const v = validateAuthorizeParams(base(), client, RESOURCE);
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.params).toEqual({
      clientId: "mcp_abc",
      redirectUri: "https://claude.ai/cb",
      codeChallenge: "abc123",
      scope: "mcp:bank.read",
      resource: RESOURCE,
      state: "xyz",
    });
  });

  it("rejects a non-code response_type", () => {
    expect(validateAuthorizeParams(base({ response_type: "token" }), client, RESOURCE)).toMatchObject({
      ok: false,
      error: "unsupported_response_type",
    });
  });

  it("rejects a redirect_uri that is not an EXACT registered match", () => {
    expect(
      validateAuthorizeParams(base({ redirect_uri: "https://claude.ai/cb/evil" }), client, RESOURCE),
    ).toMatchObject({ ok: false, error: "invalid_request" });
    expect(
      validateAuthorizeParams(base({ redirect_uri: "https://evil.example/cb" }), client, RESOURCE),
    ).toMatchObject({ ok: false, error: "invalid_request" });
  });

  it("requires a PKCE S256 challenge", () => {
    expect(validateAuthorizeParams(base({ code_challenge: undefined }), client, RESOURCE)).toMatchObject({
      ok: false,
      error: "invalid_request",
    });
    expect(
      validateAuthorizeParams(base({ code_challenge_method: "plain" }), client, RESOURCE),
    ).toMatchObject({ ok: false, error: "invalid_request" });
  });

  it("requires resource == the canonical MCP URI (RFC 8707)", () => {
    expect(
      validateAuthorizeParams(base({ resource: "https://other.example/mcp" }), client, RESOURCE),
    ).toMatchObject({ ok: false, error: "invalid_target" });
    expect(validateAuthorizeParams(base({ resource: undefined }), client, RESOURCE)).toMatchObject({
      ok: false,
      error: "invalid_target",
    });
  });

  it("rejects an unsupported scope and defaults a missing one", () => {
    expect(validateAuthorizeParams(base({ scope: "mcp:write" }), client, RESOURCE)).toMatchObject({
      ok: false,
      error: "invalid_scope",
    });
    const v = validateAuthorizeParams(base({ scope: undefined }), client, RESOURCE);
    expect(v.ok && v.params.scope).toBe("mcp:bank.read");
  });

  it("treats state as optional passthrough", () => {
    const v = validateAuthorizeParams(base({ state: undefined }), client, RESOURCE);
    expect(v.ok && v.params.state).toBeUndefined();
  });

  it("rejects a client not registered for the authorization_code grant", () => {
    const refreshOnly = { ...client, grantTypes: ["refresh_token"] };
    expect(validateAuthorizeParams(base(), refreshOnly, RESOURCE)).toMatchObject({
      ok: false,
      error: "unauthorized_client",
    });
  });
});

describe("renderConsentHtml", () => {
  const params: AuthorizeParams = {
    clientId: "mcp_abc",
    redirectUri: "https://claude.ai/cb",
    codeChallenge: "abc123",
    scope: "mcp:bank.read",
    resource: RESOURCE,
    state: "xyz",
  };

  it("names the client + scope, carries hidden fields + csrf, and discloses raw egress", () => {
    const html = renderConsentHtml({
      clientName: "Claude Desktop",
      redirectUri: "https://claude.ai/cb",
      scope: "mcp:bank.read",
      csrfToken: "csrf-tok",
      params,
    });
    expect(html).toContain("Claude Desktop");
    expect(html).toContain("mcp:bank.read");
    expect(html).toContain('name="csrf" value="csrf-tok"');
    expect(html).toContain('name="code_challenge" value="abc123"');
    // response_type must be carried so the consent POST re-validation passes.
    expect(html).toContain('name="response_type" value="code"');
    expect(html).toContain('action="/mcp/oauth/consent"');
    expect(html).toContain('value="approve"');
    expect(html).toContain('value="deny"');
    expect(html.toLowerCase()).toContain("raw"); // the egress disclosure
  });

  it("HTML-escapes a hostile client name (no script injection)", () => {
    const html = renderConsentHtml({
      clientName: '<script>alert(1)</script>',
      redirectUri: "https://claude.ai/cb",
      scope: "mcp:bank.read",
      csrfToken: "t",
      params,
    });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
  });
});
