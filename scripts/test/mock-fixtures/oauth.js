// OAuth token-exchange fixture for the mock provider server.
//
// This one is implemented (not a stub) because it is tiny and the dev:stack / Strategy-A
// variant needs it: with GOOGLE_OAUTH_TOKEN_URL pointed at the mock, the REAL
// refreshGoogleAccessToken (packages/connections/src/oauth/refresh.ts) POSTs a
// grant_type=refresh_token form and expects a Google-shaped token response.
//
// CONTRACT (Google OAuth token endpoint):
//   POST /oauth2/token  (application/x-www-form-urlencoded; any refresh_token)
//     -> { access_token, expires_in, scope, token_type, id_token? }
//
// The default self-contained harness (Strategy B, mock repository) does NOT hit this; it
// is here so the dev:stack variant works without a real Google round-trip.
//
// No em dashes (CLAUDE.md).

function tokenResponse() {
  return {
    access_token: "mock-access-token",
    expires_in: 3600,
    scope: "https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.send",
    token_type: "Bearer",
  };
}

module.exports = {
  tokenResponse,
};
