// OAuth discovery metadata builders (RFC 9728 + RFC 8414).

import { describe, expect, it } from "vitest";
import {
  protectedResourceMetadata,
  authServerMetadata,
  protectedResourceMetadataUrl,
} from "../../../src/routes/mcp/oauth/metadata.js";

const BASE = "https://connai.dev";

describe("protectedResourceMetadata (RFC 9728)", () => {
  it("advertises the canonical /mcp resource + the AS", () => {
    const m = protectedResourceMetadata(BASE);
    expect(m["resource"]).toBe("https://connai.dev/mcp");
    expect(m["authorization_servers"]).toEqual(["https://connai.dev"]);
    expect(m["scopes_supported"]).toEqual(["mcp:bank.read"]);
    expect(m["bearer_methods_supported"]).toEqual(["header"]);
  });

  it("trims a trailing slash on the base", () => {
    expect(protectedResourceMetadata("https://connai.dev/")["resource"]).toBe(
      "https://connai.dev/mcp",
    );
  });
});

describe("authServerMetadata (RFC 8414)", () => {
  it("advertises the endpoints, PKCE S256, and public-client auth", () => {
    const m = authServerMetadata(BASE);
    expect(m["issuer"]).toBe("https://connai.dev");
    expect(m["authorization_endpoint"]).toBe("https://connai.dev/mcp/oauth/authorize");
    expect(m["token_endpoint"]).toBe("https://connai.dev/mcp/oauth/token");
    expect(m["registration_endpoint"]).toBe("https://connai.dev/mcp/oauth/register");
    expect(m["jwks_uri"]).toBe("https://connai.dev/.well-known/jwks.json");
    expect(m["code_challenge_methods_supported"]).toEqual(["S256"]);
    expect(m["grant_types_supported"]).toEqual(["authorization_code", "refresh_token"]);
    expect(m["response_types_supported"]).toEqual(["code"]);
    expect(m["token_endpoint_auth_methods_supported"]).toEqual(["none"]);
  });
});

describe("protectedResourceMetadataUrl", () => {
  it("points at the well-known PRM doc", () => {
    expect(protectedResourceMetadataUrl(BASE)).toBe(
      "https://connai.dev/.well-known/oauth-protected-resource",
    );
  });
});
