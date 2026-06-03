// Unit: connect-gmail authorize-URL construction (gmail-live), no network.
//
// buildGmailAuthorizeUrl reuses the LIFTED gmail platform config (OAUTH_CONFIG)
// + GMAIL_OMNICHANNEL_SCOPES. This asserts the URL carries the right endpoint,
// the registered redirect URI, the offline/consent params (so Google always
// returns a refresh_token), and the exact omnichannel scopes, WITHOUT importing
// any network or DB module (the script's main() is guarded so importing the
// pure function does not run it).

import { describe, expect, it } from "vitest";
import { buildGmailAuthorizeUrl } from "../../../../scripts/dev/connect-gmail.js";

describe("buildGmailAuthorizeUrl", () => {
  const url = new URL(
    buildGmailAuthorizeUrl({
      clientId: "test-client-id.apps.googleusercontent.com",
      redirectUri: "http://localhost:4000/oauth/gmail/callback",
      state: "signed-state-token",
    }),
  );

  it("targets the Google authorize endpoint", () => {
    expect(url.origin + url.pathname).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
  });

  it("carries the registered redirect URI + client id + state", () => {
    expect(url.searchParams.get("redirect_uri")).toBe(
      "http://localhost:4000/oauth/gmail/callback",
    );
    expect(url.searchParams.get("client_id")).toBe(
      "test-client-id.apps.googleusercontent.com",
    );
    expect(url.searchParams.get("state")).toBe("signed-state-token");
    expect(url.searchParams.get("response_type")).toBe("code");
  });

  it("requests offline access + consent so Google returns a refresh_token", () => {
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("include_granted_scopes")).toBe("true");
  });

  it("requests exactly the Gmail omnichannel scopes", () => {
    const scopes = (url.searchParams.get("scope") ?? "").split(" ");
    expect(scopes).toEqual([
      "openid",
      "email",
      "https://www.googleapis.com/auth/gmail.modify",
      "https://www.googleapis.com/auth/gmail.send",
    ]);
  });
});
