// connect-gmail: out-of-band REAL Google OAuth connect for local dev.
//
// Completes the REAL OAuth consent against a Google OAuth client you supply
// (Testing-mode is fine) and stores a REAL refresh token for the seeded
// workspace `wsp_seed_default`, so the lifted GmailConnector can read + send
// against a real mailbox. It REUSES the lifted OAuth code end to end:
//   - OAUTH_CONFIG / getOAuthEnv (oauth/platforms.ts) for the authorize +
//     token endpoints and the client id/secret env resolution,
//   - GMAIL_OMNICHANNEL_SCOPES (gmail/scopes.ts) for the requested scopes,
//   - createOAuthStatePayload / signOAuthState (oauth/state.ts) for the CSRF
//     state token,
//   - exchangeGoogleCode (oauth/token-exchange.ts) for the code -> tokens +
//     mailbox-email resolution (from the OIDC id_token),
//   - saveCredential (@connectai/vault) for the refresh-token-only vault write.
// The ProviderConnection / ProviderAccount upsert MIRRORS the production
// callback route (apps/api/src/routes/oauth/[provider]/callback.ts).
//
// REDIRECT URI: http://localhost:4000/oauth/gmail/callback. This script starts a
// TEMPORARY http listener on :4000 at that path to capture the ?code=. The API
// MUST BE STOPPED during connect (it owns :4000). Register this exact redirect
// URI in your Google OAuth client.
//
// RUN:
//   1. Stop the API (it owns :4000).
//   2. export GOOGLE_OAUTH_CLIENT_ID=... GOOGLE_OAUTH_CLIENT_SECRET=...
//   3. npx tsx scripts/dev/connect-gmail.ts
//   4. Open the printed URL, approve (the "unverified app" / "Google hasn't
//      verified this app" screen is EXPECTED in Testing mode: Advanced ->
//      Go to <app> (unsafe)). The listener captures the code and finishes.
//
// Idempotent: re-connecting the same mailbox updates the same Credential /
// ProviderConnection / ProviderAccount rows (keyed like the callback route).
//
// No em dashes (CLAUDE.md).

// Load .env.local before importing @connectai/database (the prisma singleton reads
// DATABASE_URL at construction with no fallback). Side-effecting import first.
import { requireEnv } from "./load-env-local.js";

import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import {
  OAUTH_CONFIG,
  getOAuthEnv,
  GMAIL_OMNICHANNEL_SCOPES,
  createOAuthStatePayload,
  signOAuthState,
  exchangeGoogleCode,
} from "@connectai/connections";

const WORKSPACE_ID = "wsp_seed_default";
const PROVIDER = "gmail" as const;
const LISTEN_PORT = 4000;
const REDIRECT_PATH = "/oauth/gmail/callback";
const REDIRECT_URI = `http://localhost:${LISTEN_PORT}${REDIRECT_PATH}`;

function fail(message: string): never {
  console.error(`[connect-gmail] ${message}`);
  process.exit(1);
}

function printSetupInstructions(): void {
  console.error(
    [
      "",
      "GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET are not set.",
      "",
      "Set up a Testing-mode Google OAuth client, then re-run:",
      "",
      "  1. https://console.cloud.google.com/ -> create / pick a project.",
      "  2. APIs & Services -> Enable APIs: enable the Gmail API.",
      "  3. APIs & Services -> OAuth consent screen:",
      "       - User type: External, Publishing status: Testing.",
      "       - Add YOUR Google account as a Test user (required in Testing mode).",
      "       - Scopes: gmail.modify + gmail.send (plus openid, email).",
      "  4. APIs & Services -> Credentials -> Create Credentials -> OAuth client ID:",
      "       - Application type: Web application.",
      `       - Authorized redirect URI: ${REDIRECT_URI}`,
      "  5. Copy the Client ID + Client secret, then:",
      "",
      "       export GOOGLE_OAUTH_CLIENT_ID=<client-id>",
      "       export GOOGLE_OAUTH_CLIENT_SECRET=<client-secret>",
      "       npx tsx scripts/dev/connect-gmail.ts",
      "",
      "  NOTE: STOP the API first (this script needs port 4000 for the redirect).",
      "",
    ].join("\n"),
  );
}

/**
 * Build the Google authorize URL from the LIFTED gmail platform config. Mirrors
 * the API authorize route's construction: scopes = GMAIL_OMNICHANNEL_SCOPES,
 * access_type=offline + prompt=consent + include_granted_scopes=true (so Google
 * always returns a refresh_token), plus the signed CSRF state.
 *
 * Exported for unit tests (URL + redirect construction, no network).
 */
export function buildGmailAuthorizeUrl(args: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const config = OAUTH_CONFIG[PROVIDER];
  const url = new URL(config.authorizationUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", args.clientId);
  url.searchParams.set("redirect_uri", args.redirectUri);
  url.searchParams.set("scope", GMAIL_OMNICHANNEL_SCOPES.join(" "));
  url.searchParams.set("state", args.state);
  // The Gmail platform config carries access_type/prompt/include_granted_scopes.
  for (const [key, value] of Object.entries(config.authorizationParams ?? {})) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

/**
 * Start the temporary :4000 listener and resolve with the captured ?code= once
 * Google redirects back. The returned state is checked against the expected
 * value by the caller. Rejects on a Google error param or a listener failure.
 */
function captureAuthorizationCode(
  expectedState: string,
): Promise<{ code: string }> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      if (!req.url) {
        res.writeHead(400).end("no url");
        return;
      }
      const reqUrl = new URL(req.url, REDIRECT_URI);
      if (reqUrl.pathname !== REDIRECT_PATH) {
        res.writeHead(404).end("not found");
        return;
      }
      const error = reqUrl.searchParams.get("error");
      const code = reqUrl.searchParams.get("code");
      const state = reqUrl.searchParams.get("state");

      if (error) {
        res
          .writeHead(400, { "content-type": "text/plain" })
          .end(`Google returned error: ${error}. You can close this tab.`);
        server.close();
        reject(new Error(`Google returned error: ${error}`));
        return;
      }
      if (!code) {
        res.writeHead(400, { "content-type": "text/plain" }).end("missing code");
        return;
      }
      if (state !== expectedState) {
        res
          .writeHead(400, { "content-type": "text/plain" })
          .end("state mismatch; rejected. You can close this tab.");
        server.close();
        reject(new Error("state mismatch on callback"));
        return;
      }
      res.writeHead(200, { "content-type": "text/html" }).end(
        "<html><body><h2>Gmail connected.</h2>" +
          "<p>You can close this tab and return to the terminal.</p></body></html>",
      );
      server.close();
      resolve({ code });
    });

    server.on("error", (e: NodeJS.ErrnoException) => {
      if (e.code === "EADDRINUSE") {
        reject(
          new Error(
            `port ${LISTEN_PORT} is in use. STOP the API (it owns :4000) and re-run.`,
          ),
        );
        return;
      }
      reject(e);
    });
    server.listen(LISTEN_PORT);
  });
}

async function main(): Promise<void> {
  // Check the OAuth client creds FIRST (the user's first blocker), before the
  // DB: a missing client id/secret should surface the Console setup steps, not a
  // DATABASE_URL error.
  const config = OAUTH_CONFIG[PROVIDER];
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    printSetupInstructions();
    process.exit(1);
  }
  const clientId = env.clientId;

  // The DB is needed for the post-exchange upsert; assert it before we send the
  // user through consent so a missing DATABASE_URL fails fast, not after consent.
  requireEnv("DATABASE_URL");

  // Signed CSRF state via the lifted state helpers. signOAuthState requires
  // OAUTH_STATE_SECRET; for this out-of-band script we provide an ephemeral
  // per-run secret if the env does not set one (the state never leaves this
  // process: we both sign it and verify the returned value by equality).
  if (!process.env["OAUTH_STATE_SECRET"]) {
    process.env["OAUTH_STATE_SECRET"] = randomBytes(32).toString("base64url");
  }
  const statePayload = createOAuthStatePayload({
    workspaceId: WORKSPACE_ID,
    returnTo: "/connections",
    provider: PROVIDER,
  });
  const state = signOAuthState(statePayload);

  const authorizeUrl = buildGmailAuthorizeUrl({
    clientId,
    redirectUri: REDIRECT_URI,
    state,
  });

  console.log("[connect-gmail] redirect URI :", REDIRECT_URI);
  console.log(
    "[connect-gmail] STOP the API first (this script needs port 4000).",
  );
  console.log("");
  console.log("[connect-gmail] Open this URL and approve:");
  console.log("");
  console.log(authorizeUrl);
  console.log("");
  console.log(
    '[connect-gmail] The "Google hasn\'t verified this app" screen is EXPECTED ' +
      "in Testing mode (Advanced -> Go to <app> (unsafe)).",
  );
  console.log("[connect-gmail] Waiting for the redirect on :4000 ...");

  const { code } = await captureAuthorizationCode(state);
  console.log("[connect-gmail] captured authorization code; exchanging ...");

  // LIFTED: code -> { refreshToken, emailAddress, scopes } (mailbox from id_token).
  const tokens = await exchangeGoogleCode({
    provider: PROVIDER,
    code,
    redirectUri: REDIRECT_URI,
    fetcher: fetch,
  });
  if (!tokens.ok) {
    fail(
      `token exchange failed: ${tokens.error.code}: ${tokens.error.message}`,
    );
  }
  const { refreshToken, emailAddress, scopes } = tokens.data;
  console.log(`[connect-gmail] connected mailbox: ${emailAddress}`);

  // Import @connectai/database + @connectai/vault AFTER the env is loaded.
  const { saveCredential } = await import("@connectai/vault");
  const { prisma } = await import("@connectai/database");
  const { CredentialType, ExternalProvider, ProviderAccountKind } = await import(
    "@connectai/database"
  );

  // Credential key MIRRORS the callback route: `${provider}:${emailAddress}` so
  // reconnect re-targets the same row.
  const credentialLabel = `${PROVIDER}:${emailAddress}`;
  const displayName = `Gmail - ${emailAddress}`;

  // LIFTED saveCredential: upserts the Credential metadata row + writes the
  // refresh-token-only payload to the vault under cred_<id>.
  const credential = await saveCredential(
    WORKSPACE_ID,
    credentialLabel,
    CredentialType.GMAIL_OAUTH,
    { provider: PROVIDER, refreshToken, emailAddress, scopes },
  );
  console.log(`[connect-gmail] vault: wrote cred_${credential.id}`);

  // Upsert ProviderConnection(READY) on (workspaceId, provider) (mirror callback).
  const connection = await prisma.providerConnection.upsert({
    where: {
      workspaceId_provider: {
        workspaceId: WORKSPACE_ID,
        provider: ExternalProvider.GMAIL,
      },
    },
    create: {
      workspaceId: WORKSPACE_ID,
      provider: ExternalProvider.GMAIL,
      status: "READY",
      accountLabel: displayName,
      accountUrl: "https://mail.google.com",
      credentialId: credential.id,
      metadata: { source: "connect-gmail-script" },
    },
    update: {
      status: "READY",
      accountLabel: displayName,
      accountUrl: "https://mail.google.com",
      credentialId: credential.id,
      metadata: { source: "connect-gmail-script" },
    },
    select: { id: true },
  });

  // Upsert ProviderAccount(READY). Workspace-scoped findFirst + update-by-id /
  // create, mirroring the callback's os-0 split (no upsert on the
  // workspaceId-less connectionId_kind_externalAccountId key).
  const existing = await prisma.providerAccount.findFirst({
    where: {
      workspaceId: WORKSPACE_ID,
      connectionId: connection.id,
      kind: ProviderAccountKind.GMAIL_MAILBOX,
      externalAccountId: emailAddress,
    },
    select: { id: true },
  });
  let providerAccountId: string;
  if (existing) {
    const updated = await prisma.providerAccount.update({
      where: { id_workspaceId: { id: existing.id, workspaceId: WORKSPACE_ID } },
      data: {
        credentialId: credential.id,
        status: "READY",
        displayName,
        accountUrl: "https://mail.google.com",
        metadata: { source: "connect-gmail-script", scopes },
        lastError: null,
      },
      select: { id: true },
    });
    providerAccountId = updated.id;
  } else {
    const created = await prisma.providerAccount.create({
      data: {
        workspaceId: WORKSPACE_ID,
        connectionId: connection.id,
        credentialId: credential.id,
        provider: ExternalProvider.GMAIL,
        kind: ProviderAccountKind.GMAIL_MAILBOX,
        status: "READY",
        externalAccountId: emailAddress,
        displayName,
        accountUrl: "https://mail.google.com",
        metadata: { source: "connect-gmail-script", scopes },
        lastError: null,
      },
      select: { id: true },
    });
    providerAccountId = created.id;
  }

  await prisma.$disconnect();

  console.log("");
  console.log("[connect-gmail] OK. Connected:");
  console.log(
    JSON.stringify(
      {
        workspaceId: WORKSPACE_ID,
        emailAddress,
        providerConnectionId: connection.id,
        providerAccountId,
        credentialId: credential.id,
      },
      null,
      2,
    ),
  );
  console.log("");
  console.log("[connect-gmail] Next: npx tsx scripts/dev/gmail-read-smoke.ts");
}

// Run main() ONLY when invoked as the entry point (not when a test imports
// buildGmailAuthorizeUrl). process.argv[1] is the executed script path under tsx.
const _invokedDirectly =
  typeof process.argv[1] === "string" &&
  /connect-gmail\.(ts|js)$/.test(process.argv[1]);
if (_invokedDirectly) {
  main().catch((e: unknown) => {
    console.error(
      "[connect-gmail] threw:",
      e instanceof Error ? e.stack ?? e.message : e,
    );
    process.exit(1);
  });
}
