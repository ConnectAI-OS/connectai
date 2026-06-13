// Live connector factory: the connectai analogue of the Stafr server-adapters.ts assembly. Resolves a
// READY ProviderAccount, reads its credential from the vault by `cred_<id>`, refreshes the Google
// access token, wires the transports + send fn, and registers both connectors into a registry keyed
// by connector-id ('gmail', 'google-calendar'). The loop then resolves a Connector by id and never
// learns which mechanism backs it.
//
// This is the only node-only module in the connectors surface: it imports @connectai/vault +
// @connectai/database. It stays framework-free (no Fastify / Next). The Stafr lead/contact/Instagram /
// dispatchEmail couplings are dropped: a connectai read query is workspace + account + filter, not
// lead-channel-shaped.
//
// PRIVACY (database rules section 5): the refresh token is read from the vault only, never from the
// db, and is never logged. The db row holds only the vault credential reference + non-sensitive
// metadata.

import { z } from "zod";
import { err, ok, type AppResult } from "@connectai/result";
import { prisma, type ExternalProvider } from "@connectai/database";
import { readSecret } from "@connectai/vault";
import {
  ConnectorRegistry,
  type Connector,
} from "@connectai/connectors-core";
import { refreshGoogleAccessToken } from "../oauth/refresh.js";
import {
  SovereignGoogleCredentialSchema,
  mintGoogleImpersonatedToken,
  type GoogleServiceAccountKey,
} from "../oauth/sovereign.js";
import { OAUTH_CONFIG } from "../oauth/platforms.js";
import { sendGmailMessage } from "../oauth/transport.js";
import {
  GmailConnector,
  type GmailSendFn,
  type GmailSynthesize,
} from "./gmail-connector.js";
import {
  CalendarConnector,
  type CalendarSynthesize,
} from "./calendar-connector.js";
import { createCalendarTransport } from "./calendar/transport.js";
import type { GmailSearchTransport } from "../gmail/search.js";
import type { GmailThreadTransport } from "../gmail/thread.js";

const GOOGLE_API_BASE = "https://gmail.googleapis.com/gmail/v1";

// The vault credential payload shape for a Google OAuth account: a refresh token + the connected
// mailbox address (the owner's own mailbox, the OAuth-side identity, not a third-party address).
const GoogleOAuthCredentialSecretSchema = z
  .object({
    provider: z.enum(["gmail", "google-calendar"]).optional(),
    refreshToken: z.string().min(1),
    emailAddress: z.string().min(1).optional(),
  })
  .passthrough();

// The Google credential is now one of two shapes: the legacy per-user OAuth refresh token, OR a
// sovereign service-account credential (Option E, CON-32). resolveAccountSecret discriminates by
// safeParse (the OAuth shape is a passthrough object, so `in`-narrowing would not work), and the token
// getter either refreshes (OAuth) or mints an impersonated token (DWD).

// The DWD scopes a sovereign Google token is minted with when the credential does not pin its own. The
// shared Gmail+Calendar account (if-3 invariant) reads both surfaces, so the default covers both
// read-only scopes. The admin's granted scopes (credential.scopes) override this when present.
const DEFAULT_SOVEREIGN_GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
] as const;

type SovereignGoogle = {
  serviceAccountKey: GoogleServiceAccountKey;
  subject: string;
  scopes: string[];
};

type ResolvedAccount = {
  workspaceId: string;
  providerAccountId: string;
  provider: ExternalProvider;
  credentialId: string;
  emailAddress: string;
  // Exactly one of these is set. OAuth accounts carry a refresh token; sovereign accounts carry the
  // service-account credential + impersonation subject.
  refreshToken: string | null;
  sovereign: SovereignGoogle | null;
};

function factoryError(
  code: string,
  message: string,
  statusHint = 400,
): AppResult<never> {
  return err({ code, message, statusHint });
}

// Resolve a READY ProviderAccount + its vault-backed refresh token. The credential is read from the
// vault by `cred_<id>`; the db is never the source of the plaintext token (database rules section 5).
async function resolveAccountSecret(args: {
  workspaceId: string;
  providerAccountId: string;
}): Promise<AppResult<ResolvedAccount>> {
  const account = await prisma.providerAccount.findFirst({
    where: { id: args.providerAccountId, workspaceId: args.workspaceId },
    select: {
      id: true,
      workspaceId: true,
      provider: true,
      status: true,
      externalAccountId: true,
      credentialId: true,
      connection: { select: { credentialId: true } },
    },
  });
  if (!account) {
    return factoryError(
      "PROVIDER_ACCOUNT_NOT_FOUND",
      "Connected account was not found.",
      404,
    );
  }
  if (account.status !== "READY") {
    return factoryError(
      "PROVIDER_ACCOUNT_NOT_READY",
      "Account needs to be reconnected.",
      412,
    );
  }
  const credentialId = account.credentialId ?? account.connection.credentialId;
  if (!credentialId) {
    return factoryError(
      "PROVIDER_CREDENTIAL_MISSING",
      "Account has no credential.",
      412,
    );
  }

  let raw: unknown;
  try {
    raw = JSON.parse(await readSecret(`cred_${credentialId}`));
  } catch (cause) {
    return factoryError(
      "PROVIDER_CREDENTIAL_UNREADABLE",
      cause instanceof Error ? cause.message : "Could not read credential.",
      500,
    );
  }

  // Discriminate the credential mode by safeParse rather than `in` narrowing: the OAuth arm is a
  // passthrough object (an index signature), so `"kind" in secret` is always true and would not narrow.
  const sovereign = SovereignGoogleCredentialSchema.safeParse(raw);
  if (sovereign.success) {
    // Sovereign (Option E): the impersonation subject is the mailbox this ProviderAccount represents
    // (externalAccountId). One service-account key drives a subject per mailbox, so the subject is taken
    // from the account row, not the credential. The credential's `subjects` list is the connect-flow
    // selection that produced these accounts; it is not re-checked per read here.
    const subject = account.externalAccountId;
    if (!subject) {
      return factoryError(
        "PROVIDER_SUBJECT_MISSING",
        "Sovereign Google account has no mailbox subject to impersonate.",
        412,
      );
    }
    const cred = sovereign.data;
    return ok({
      workspaceId: account.workspaceId,
      providerAccountId: account.id,
      provider: account.provider,
      credentialId,
      emailAddress: subject,
      refreshToken: null,
      sovereign: {
        serviceAccountKey: cred.serviceAccountKey,
        subject,
        scopes:
          cred.scopes && cred.scopes.length > 0
            ? cred.scopes
            : [...DEFAULT_SOVEREIGN_GOOGLE_SCOPES],
      },
    });
  }

  const oauth = GoogleOAuthCredentialSecretSchema.safeParse(raw);
  if (!oauth.success) {
    return factoryError(
      "PROVIDER_CREDENTIAL_UNREADABLE",
      "Credential did not match the OAuth or sovereign Google shape.",
      500,
    );
  }
  return ok({
    workspaceId: account.workspaceId,
    providerAccountId: account.id,
    provider: account.provider,
    credentialId,
    emailAddress: oauth.data.emailAddress ?? account.externalAccountId,
    refreshToken: oauth.data.refreshToken,
    sovereign: null,
  });
}

// Mint a Google access token for the resolved account: refresh an OAuth refresh token, or mint an
// impersonated DWD token for a sovereign service-account credential. The single branch point both the
// repository token getter and the refresh probe route through, so OAuth and sovereign accounts are
// indistinguishable to the connector mechanics downstream.
async function mintGoogleAccessTokenFor(
  resolved: ResolvedAccount,
  fetcher: typeof fetch,
): Promise<AppResult<string>> {
  if (resolved.sovereign) {
    const minted = await mintGoogleImpersonatedToken({
      serviceAccountKey: resolved.sovereign.serviceAccountKey,
      subject: resolved.sovereign.subject,
      scopes: resolved.sovereign.scopes,
      fetcher,
    });
    if (!minted.ok) return minted;
    return ok(minted.data.accessToken);
  }
  if (!resolved.refreshToken) {
    return factoryError(
      "PROVIDER_CREDENTIAL_MISSING",
      "Account has no refresh token or service-account credential.",
      412,
    );
  }
  const refreshed = await refreshGoogleAccessToken({
    provider: resolved.provider === "GMAIL" ? "gmail" : "google-calendar",
    refreshToken: resolved.refreshToken,
    fetcher,
  });
  if (!refreshed.ok) return refreshed;
  return ok(refreshed.data.accessToken);
}

// A repository whose access-token getter refreshes a fresh Google access token from the vault-held
// refresh token at call time (Google tokens are short-lived; we never cache one). This is the
// (workspaceId, providerAccountId) access port the lifted Gmail / Calendar mechanics consume.
function buildRepository(resolved: ResolvedAccount, fetcher: typeof fetch) {
  const accessToken = async (): Promise<AppResult<string>> =>
    mintGoogleAccessTokenFor(resolved, fetcher);

  return {
    async getAccountAccessToken(): Promise<AppResult<string>> {
      return accessToken();
    },
    async getAccountEmailAddress(): Promise<AppResult<string>> {
      return ok(resolved.emailAddress);
    },
    async getReplyContext(replyArgs: {
      externalConversationId: string;
    }): Promise<
      AppResult<{
        refreshToken: string;
        credentialId: string;
        from: string;
        to: string;
        subject: string | null;
        inReplyTo: string | null;
        references: string | null;
      }>
    > {
      // Reply context is metadata-only: the send fn re-refreshes from the vault refresh token. The
      // `to` is the account mailbox by default (the live recipient comes from the action when a new
      // conversation is started); subject / threading headers are resolved live by the caller.
      void replyArgs;
      // Sovereign (Option E) accounts have no refresh token; send is out of scope for them. The empty
      // string flows through the send path, which is unused for sovereign read-only ingestion.
      return ok({
        refreshToken: resolved.refreshToken ?? "",
        credentialId: resolved.credentialId,
        from: resolved.emailAddress,
        to: resolved.emailAddress,
        subject: null,
        inReplyTo: null,
        references: null,
      });
    },
    async getNewConversationContext(newArgs: {
      to: string;
    }): Promise<
      AppResult<{
        refreshToken: string;
        credentialId: string;
        from: string;
        to: string;
      }>
    > {
      return ok({
        refreshToken: resolved.refreshToken ?? "",
        credentialId: resolved.credentialId,
        from: resolved.emailAddress,
        to: newArgs.to,
      });
    },
  };
}

// Gmail search + thread fetch transports over the Gmail REST API. Ported from the Stafr
// gmail*Transport: a thin { ok, status, data } fetch wrapper the lifted mechanics consume. Exported so
// the demo-seed harness wires the SAME transports against the provider mock server (no third copy).
export function buildGmailTransports(fetcher: typeof fetch): {
  searchTransport: GmailSearchTransport;
  threadTransport: GmailThreadTransport;
} {
  const apiBase = process.env["GMAIL_API_URL"] ?? GOOGLE_API_BASE;

  const fetchThread = async (input: {
    accessToken: string;
    threadId: string;
  }) => {
    const response = await fetcher(
      `${apiBase}/users/me/threads/${encodeURIComponent(input.threadId)}?format=full`,
      {
        headers: {
          authorization: `Bearer ${input.accessToken}`,
          accept: "application/json",
        },
      },
    );
    const data = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, data };
  };

  const searchTransport: GmailSearchTransport = {
    async searchThreads(input) {
      const url = new URL(`${apiBase}/users/me/threads`);
      url.searchParams.set("q", input.query);
      const response = await fetcher(url.toString(), {
        headers: {
          authorization: `Bearer ${input.accessToken}`,
          accept: "application/json",
        },
      });
      const data = await response.json().catch(() => null);
      return { ok: response.ok, status: response.status, data };
    },
    fetchThread,
    // M3 incremental: users.history.list from a startHistoryId. A 404/410 (history pruned) is
    // surfaced as-is so listGmailHistoryDelta maps it to a full re-sync. `data` carries thread ids +
    // the historyId watermark only; no body is read here (the thread-fetch path synthesizes).
    async listHistory(input) {
      const url = new URL(`${apiBase}/users/me/history`);
      url.searchParams.set("startHistoryId", input.startHistoryId);
      if (input.pageToken) url.searchParams.set("pageToken", input.pageToken);
      const response = await fetcher(url.toString(), {
        headers: {
          authorization: `Bearer ${input.accessToken}`,
          accept: "application/json",
        },
      });
      const data = await response.json().catch(() => null);
      return { ok: response.ok, status: response.status, data };
    },
    // M3 cursor seed: users.getProfile carries the mailbox's current historyId watermark.
    async getProfileHistoryId(input) {
      const response = await fetcher(`${apiBase}/users/me/profile`, {
        headers: {
          authorization: `Bearer ${input.accessToken}`,
          accept: "application/json",
        },
      });
      const data = await response.json().catch(() => null);
      return { ok: response.ok, status: response.status, data };
    },
  };

  const threadTransport: GmailThreadTransport = {
    fetchThread,
    async markThreadRead() {
      // markRead is intentionally out of the Connector contract (webhook/F-later concern). Surface a
      // benign no-op so the lifted thread mechanics type-check without a network call.
      return { ok: true, status: 200, data: null };
    },
  };

  return { searchTransport, threadTransport };
}

export type ServerConnectorsResult = {
  registry: ConnectorRegistry;
  gmail: Connector;
  calendar: Connector;
};

// LOAD-BEARING INVARIANT (if-3): buildServerConnectors resolves ONE ProviderAccount row and wires
// both the Gmail and Calendar connectors from it. The Calendar refresh derives its provider from
// that single row, so a GMAIL-provider account refreshes Calendar tokens through the *gmail* OAuth
// config. That is only correct because the gmail and google-calendar platform configs share one
// Google OAuth client: same token URL and same client id/secret env vars (a single consent covers
// both surfaces, platforms.ts). This asserts that invariant at wire time so a future per-provider
// divergence (a distinct Calendar token URL or client) fails LOUDLY here instead of silently
// refreshing Calendar against the wrong provider. A connectors-core test pins the same assumption.
export function assertSharedGoogleOAuthClient(): void {
  const gmail = OAUTH_CONFIG.gmail;
  const calendar = OAUTH_CONFIG["google-calendar"];
  const sameClient =
    gmail.tokenUrl === calendar.tokenUrl &&
    gmail.clientIdEnv === calendar.clientIdEnv &&
    gmail.clientSecretEnv === calendar.clientSecretEnv &&
    gmail.tokenUrlEnv === calendar.tokenUrlEnv;
  if (!sameClient) {
    throw new Error(
      "Gmail and Calendar OAuth configs no longer share one Google client (token URL / client id / client secret diverged). " +
        "buildServerConnectors refreshes both connectors from a single resolved account and relies on this shared client; " +
        "wire an explicit per-connector provider before allowing them to diverge.",
    );
  }
}

// Assemble + register both connectors for a workspace account. The same Google credential drives
// both surfaces (one consent covers Gmail + Calendar), so this resolves the account once and wires
// both. Pass an existing registry to register into it, or omit to get a fresh one.
export async function buildServerConnectors(args: {
  workspaceId: string;
  providerAccountId: string;
  registry?: ConnectorRegistry;
  fetcher?: typeof fetch;
  // Optional override for the Gmail raw->derived synthesizer. When omitted, GmailConnector uses its
  // body-free default (a count summary). A caller (e.g. the ingest pipeline) passes a real
  // local-model synthesizer here so read() returns derived CONTENT, not just a count. The connector
  // package stays free of @connectai/inference: the synthesizer is injected from the host.
  gmailSynthesize?: GmailSynthesize;
  // Optional cap on how many of the newest Gmail threads read() fetches + synthesizes (forwarded to
  // GmailConnector.limit). Useful to keep a local-model demo run bounded. Omit for no limit.
  gmailThreadLimit?: number;
  // Optional override for the Calendar raw->derived synthesizer (M6). When omitted, CalendarConnector
  // uses its body-free default (a count summary). The live ingest path passes the M1-style no-PII
  // synthesizer here (a cache-backed sync reader over pre-computed derived lines) so read() returns
  // derived CONTENT, not just a count. The connector package stays free of @connectai/inference: the
  // synthesizer is injected from the host (apps/api), exactly like gmailSynthesize.
  calendarSynthesize?: CalendarSynthesize;
}): Promise<AppResult<ServerConnectorsResult>> {
  // Fail loudly if the shared-Google-client invariant the dual-wire relies on ever breaks (if-3).
  assertSharedGoogleOAuthClient();

  const fetcher = args.fetcher ?? fetch;
  const resolved = await resolveAccountSecret({
    workspaceId: args.workspaceId,
    providerAccountId: args.providerAccountId,
  });
  if (!resolved.ok) return resolved;

  const repository = buildRepository(resolved.data, fetcher);
  const { searchTransport, threadTransport } = buildGmailTransports(fetcher);

  const send: GmailSendFn = (input) => sendGmailMessage({ ...input, fetcher });

  const refreshProbe = async (): Promise<AppResult<string>> =>
    mintGoogleAccessTokenFor(resolved.data, fetcher);

  // Production owner-identity resolver for the activity-graph per-person edges, SHARED by both
  // connectors (Gmail + Calendar resolve from the same account): returns the owner's own connected
  // mailbox address (ProviderAccount.externalAccountId) so read() can mark the owner's participation
  // isOwnerSide. The returned address is transient PII consumed only by matchesIdentity inside read();
  // it is never placed on a LakeRecord or persisted (database rules section 2). Scope the lookup by
  // workspace (default-deny), matching resolveAccountSecret's { id, workspaceId } pattern in this
  // file: a providerAccountId is never trusted cross-workspace. Returns undefined when not found.
  const resolveOwnerIdentity = async ({
    workspaceId,
    providerAccountId,
  }: {
    workspaceId: string;
    providerAccountId: string;
  }): Promise<string | undefined> => {
    const account = await prisma.providerAccount.findFirst({
      where: { id: providerAccountId, workspaceId },
      select: { externalAccountId: true },
    });
    return account?.externalAccountId ?? undefined;
  };

  const gmail = new GmailConnector({
    repository,
    searchTransport,
    threadTransport,
    send,
    refreshProbe,
    resolveOwnerIdentity,
    ...(args.gmailSynthesize ? { synthesize: args.gmailSynthesize } : {}),
    ...(args.gmailThreadLimit !== undefined
      ? { limit: args.gmailThreadLimit }
      : {}),
  });

  const calendar = new CalendarConnector({
    repository,
    transport: createCalendarTransport(fetcher),
    refreshProbe,
    resolveOwnerIdentity,
    ...(args.calendarSynthesize ? { synthesize: args.calendarSynthesize } : {}),
  });

  const registry = args.registry ?? new ConnectorRegistry();
  registry.register("gmail", gmail);
  registry.register("google-calendar", calendar);

  return ok({ registry, gmail, calendar });
}
