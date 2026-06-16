// BYO-token onboarding service (CON-31, Option D of the sovereign-default direction). Generalizes the
// paste-and-validate pattern already shipped for Granola (connect-granola), Discord (connect-discord),
// and GitHub (connect-github) to every provider that supports a durable, long-lived token: the operator
// pastes the token instead of standing up and verifying their own OAuth app. Each provider keeps its
// existing OAuth path; this adds a token alternative.
//
// The shared connectProviderWithToken() helper is the single "validate-then-vault BYO credential"
// keystone: it (1) validates the pasted token LIVE via a transport ping, rejecting an invalid token
// BEFORE anything is written, then (2) vaults the provider's credential payload and upserts the READY
// ProviderConnection / ProviderAccount + brain Connection so the generic sync loop (buildLiveSyncEffects
// -> resolveLiveConnector -> build<Provider>Connector) ingests the workspace's data. Per-provider logic
// is confined to a small descriptor (BYO_TOKEN_PROVIDERS): the validate ping + the exact vault payload
// the existing sync build path already parses, so a BYO token is consumed by the unchanged connector.
//
// PROVIDER COMPATIBILITY: the six providers here vault a payload shape the existing sync build path
// already reads (verified against each connector's CredentialSecretSchema):
//   - slack    -> { provider, botToken | userToken }   (SlackCredentialSecretSchema reads botToken/userToken)
//   - notion   -> { provider, accessToken }             (internal integration token used as the bearer)
//   - linear   -> { provider, apiKey, authMode: "api_key" } (server selects raw-header api_key auth)
//   - stripe   -> { provider, accessToken }             (restricted key used as the bearer)
//   - intercom -> { provider, accessToken }             (access token used as the bearer)
//   - calendly -> { provider, accessToken }             (PAT: no refreshToken, used directly)
// HubSpot (private-app token, needs a no-refresh sync mode), Atlassian/Jira (API token = Basic auth +
// site base, not OAuth cloudId + Bearer), and Zoom (server-to-server account_credentials minting) each
// need a connector/sync-path change beyond this helper and are tracked in a sibling follow-up issue.
//
// PRIVACY (database.md section 5): the token lives only in the vault under cred_<id>; the DB row holds
// metadata only, never the token, never in logs. The token is request-only and never echoed back.
//
// TENANCY: every write runs inside runWithWorkspace so the $extends default-deny backstop sees the
// active tenant. workspaceId is the session-bound tenant (req.workspaceId), never client input.

import { ok, err, type AppResult } from "@connectai/result";
import {
  runWithWorkspace,
  CredentialType,
  ExternalProvider,
  ProviderAccountKind,
  type PrismaClient,
} from "@connectai/database";
import { saveCredential } from "@connectai/vault";
import {
  createSlackTransport,
  createNotionTransport,
  createLinearTransport,
  createStripeTransport,
  createIntercomTransport,
  createCalendlyTransport,
  createHubSpotTransport,
  createJiraTransport,
  createPaperclipTransport,
  mintZoomS2SAccessToken,
} from "@connectai/connections";
import {
  isDemoConnectMockEnabled,
  provisionDemoProviderConnection,
} from "./demo-connect-mock.js";

export type ConnectWithTokenResult = {
  provider: string;
  status: "READY";
  providerConnectionId: string;
  brainConnectionId: string;
};

// A live validation that, on success, returns the exact vault payload to persist for the provider. The
// payload always carries `provider` (the connector key) plus the token field(s) the sync build path
// reads. A failed ping returns an err and nothing is vaulted.
//
// `creds` is the operator-supplied credential map. Single-token providers read `creds.token`;
// multi-field providers (Jira: email/apiToken/siteUrl, Zoom: accountId/clientId/clientSecret) read their
// own keys. The required keys are declared per descriptor (credentialFields) and checked before validate.
type ValidateAndBuildPayload = (args: {
  creds: Record<string, string>;
  fetcher?: typeof fetch;
}) => Promise<AppResult<Record<string, unknown>>>;

type ByoTokenDescriptor = {
  provider: ExternalProvider;
  connectorKey: string;
  credentialType: CredentialType;
  accountKind: ProviderAccountKind;
  // One BYO account per workspace for MVP; a stable externalAccountId for the account unique key.
  externalAccountId: string;
  accountUrl: string;
  displayName: string;
  // The credential field names the operator must supply (each non-empty after trim). Single-token
  // providers declare ["token"]; multi-field providers declare every key their validate reads.
  credentialFields: readonly string[];
  // Used in the invalid-token error message so the operator knows what to paste.
  tokenGuidance: string;
  validate: ValidateAndBuildPayload;
};

// Slack accepts both bot (xoxb) and user (xoxp) tokens; the sync build reads botToken ?? userToken, so
// route the pasted token to the matching field by prefix (defaulting to botToken).
async function validateSlack(args: {
  creds: Record<string, string>;
  fetcher?: typeof fetch;
}): Promise<AppResult<Record<string, unknown>>> {
  const token = args.creds["token"] as string;
  const ping = await createSlackTransport({
    token,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  }).authTest();
  if (!ping.ok) return ping;
  const tokenField = token.startsWith("xoxp") ? "userToken" : "botToken";
  return ok({ provider: "slack", [tokenField]: token });
}

async function validateNotion(args: {
  creds: Record<string, string>;
  fetcher?: typeof fetch;
}): Promise<AppResult<Record<string, unknown>>> {
  const token = args.creds["token"] as string;
  const ping = await createNotionTransport({
    token,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  }).retrieveSelf();
  if (!ping.ok) return ping;
  return ok({ provider: "notion", accessToken: token });
}

async function validateLinear(args: {
  creds: Record<string, string>;
  fetcher?: typeof fetch;
}): Promise<AppResult<Record<string, unknown>>> {
  // A Linear personal API key authenticates with the raw key in the Authorization header (no Bearer),
  // so validate in api_key mode and vault authMode so the sync build selects the same header shape.
  const token = args.creds["token"] as string;
  const ping = await createLinearTransport({
    accessToken: token,
    options: { authMode: "api_key" },
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  }).viewer();
  if (!ping.ok) return ping;
  return ok({ provider: "linear", apiKey: token, authMode: "api_key" });
}

async function validateStripe(args: {
  creds: Record<string, string>;
  fetcher?: typeof fetch;
}): Promise<AppResult<Record<string, unknown>>> {
  const token = args.creds["token"] as string;
  const ping = await createStripeTransport({
    accessToken: token,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  }).probe();
  if (!ping.ok) return ping;
  return ok({ provider: "stripe", accessToken: token });
}

async function validateIntercom(args: {
  creds: Record<string, string>;
  fetcher?: typeof fetch;
}): Promise<AppResult<Record<string, unknown>>> {
  const token = args.creds["token"] as string;
  const ping = await createIntercomTransport({
    token,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  }).identify();
  if (!ping.ok) return ping;
  return ok({ provider: "intercom", accessToken: token });
}

async function validateCalendly(args: {
  creds: Record<string, string>;
  fetcher?: typeof fetch;
}): Promise<AppResult<Record<string, unknown>>> {
  const token = args.creds["token"] as string;
  const ping = await createCalendlyTransport({
    token,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  }).getCurrentUser();
  if (!ping.ok) return ping;
  return ok({ provider: "calendly", accessToken: token });
}

// HubSpot private-app token: a durable access token used directly as a Bearer (the connector's
// no-refresh mode keys off `accessToken` with no `refreshToken`). Validated with a live deals ping.
async function validateHubSpot(args: {
  creds: Record<string, string>;
  fetcher?: typeof fetch;
}): Promise<AppResult<Record<string, unknown>>> {
  const token = args.creds["token"] as string;
  const ping = await createHubSpotTransport({
    accessToken: token,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  }).ping();
  if (!ping.ok) return ping;
  return ok({ provider: "hubspot", accessToken: token });
}

// Jira API token: HTTP Basic (email:apiToken) against the site base URL. Validated with a live
// /rest/api/3/myself call in api_token mode. The vault payload carries authMode so the sync build path
// selects Basic-over-site-base instead of OAuth Bearer-over-cloudId.
async function validateJira(args: {
  creds: Record<string, string>;
  fetcher?: typeof fetch;
}): Promise<AppResult<Record<string, unknown>>> {
  const email = args.creds["email"] as string;
  const apiToken = args.creds["apiToken"] as string;
  const siteUrl = args.creds["siteUrl"] as string;
  let normalizedSiteUrl: string;
  try {
    normalizedSiteUrl = new URL(siteUrl).origin;
  } catch {
    return err({
      code: "JIRA_SITE_URL_INVALID",
      message: "The Jira site URL must be a full URL (e.g. https://your-team.atlassian.net).",
      statusHint: 400,
    });
  }
  const ping = await createJiraTransport({
    auth: { mode: "api_token", email, apiToken, siteUrl: normalizedSiteUrl },
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  }).getMyself();
  if (!ping.ok) return ping;
  return ok({ provider: "jira", authMode: "api_token", email, apiToken, siteUrl: normalizedSiteUrl });
}

// Zoom server-to-server: the accountId + clientId + clientSecret are validated by actually minting an
// access token via the account_credentials grant (bad creds -> 401, nothing vaulted). The vault payload
// carries authMode "s2s" so the sync build mints on demand instead of using an OAuth refresh token.
async function validateZoom(args: {
  creds: Record<string, string>;
  fetcher?: typeof fetch;
}): Promise<AppResult<Record<string, unknown>>> {
  const accountId = args.creds["accountId"] as string;
  const clientId = args.creds["clientId"] as string;
  const clientSecret = args.creds["clientSecret"] as string;
  const minted = await mintZoomS2SAccessToken({
    accountId,
    clientId,
    clientSecret,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  });
  if (!minted.ok) return minted;
  return ok({ provider: "zoom", authMode: "s2s", accountId, clientId, clientSecret });
}

// Paperclip durable read token (CON-78 / CON-76): the operator pastes a board-minted read token plus
// the base URL (host OR IP, TLS-aware) and the companyId whose issues to ingest. Validated with a live
// GET ping of one issue (read-only by construction). The vault payload carries token + baseUrl +
// companyId; the connector reads them directly (no refresh).
async function validatePaperclip(args: {
  creds: Record<string, string>;
  fetcher?: typeof fetch;
}): Promise<AppResult<Record<string, unknown>>> {
  const token = args.creds["token"] as string;
  const rawBaseUrl = args.creds["baseUrl"] as string;
  const companyId = args.creds["companyId"] as string;
  let normalizedBaseUrl: string;
  try {
    // Accept a host OR an IP base URL (e.g. http://100.116.156.44:3100). Normalize to the origin so a
    // trailing path or slash is dropped before vaulting; an invalid value is an operator error (400).
    normalizedBaseUrl = new URL(rawBaseUrl).origin;
  } catch {
    return err({
      code: "PAPERCLIP_BASE_URL_INVALID",
      message:
        "The Paperclip base URL must be a full URL with a host or IP (e.g. http://100.116.156.44:3100).",
      statusHint: 400,
    });
  }
  const ping = await createPaperclipTransport({
    baseUrl: normalizedBaseUrl,
    token,
    companyId,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  }).ping();
  if (!ping.ok) {
    // CON-99 BUG-2: distinguish "could not reach the base URL" from "the token was rejected". A network
    // refusal / timeout / 5xx from the control-plane ping (statusHint 0 / 408 / 429 / >=500) means the
    // base URL is wrong or the host is unreachable, NOT that the token is bad. Surface a clear,
    // operator-facing reachability error (a 4xx that renders inline, never a generic 500) instead of the
    // generic "credential could not be validated" guidance. A genuine auth rejection (401/403) falls
    // through to the wrapper's TOKEN_INVALID path.
    const s = ping.error.statusHint;
    const unreachable = s === undefined || s === 0 || s === 408 || s === 429 || s >= 500;
    if (unreachable) {
      return err({
        code: "PAPERCLIP_BASE_URL_UNREACHABLE",
        message: `Could not reach the Paperclip base URL ${normalizedBaseUrl}. Check the base URL is correct and the Paperclip control plane is reachable from this host (${ping.error.message}).`,
        statusHint: 422,
      });
    }
    return ping;
  }
  return ok({ provider: "paperclip", token, baseUrl: normalizedBaseUrl, companyId });
}

// The BYO-token provider registry. Adding a provider whose existing sync build path already parses a
// single pasted token is a thin addition here: a descriptor + its validate ping.
export const BYO_TOKEN_PROVIDERS = {
  slack: {
    provider: ExternalProvider.SLACK,
    connectorKey: "slack",
    credentialType: CredentialType.SLACK_OAUTH,
    accountKind: ProviderAccountKind.SLACK_CHANNEL,
    externalAccountId: "slack",
    accountUrl: "https://app.slack.com",
    displayName: "Slack",
    credentialFields: ["token"],
    tokenGuidance:
      "Create a Slack app, install it to your workspace, and paste the Bot User OAuth token (xoxb-) or User OAuth token (xoxp-).",
    validate: validateSlack,
  },
  notion: {
    provider: ExternalProvider.NOTION,
    connectorKey: "notion",
    credentialType: CredentialType.NOTION_OAUTH,
    accountKind: ProviderAccountKind.NOTION_WORKSPACE,
    externalAccountId: "notion",
    accountUrl: "https://www.notion.so",
    displayName: "Notion",
    credentialFields: ["token"],
    tokenGuidance:
      "Create an internal integration at notion.so/my-integrations, share the pages with it, and paste the Internal Integration Token.",
    validate: validateNotion,
  },
  linear: {
    provider: ExternalProvider.LINEAR,
    connectorKey: "linear",
    credentialType: CredentialType.LINEAR_OAUTH,
    accountKind: ProviderAccountKind.LINEAR_WORKSPACE,
    externalAccountId: "linear",
    accountUrl: "https://linear.app",
    displayName: "Linear",
    credentialFields: ["token"],
    tokenGuidance:
      "Create a personal API key in Linear (Settings, Security & access, Personal API keys) and paste it.",
    validate: validateLinear,
  },
  stripe: {
    provider: ExternalProvider.STRIPE,
    connectorKey: "stripe",
    credentialType: CredentialType.STRIPE_OAUTH,
    accountKind: ProviderAccountKind.STRIPE_ACCOUNT,
    externalAccountId: "stripe",
    accountUrl: "https://dashboard.stripe.com",
    displayName: "Stripe",
    credentialFields: ["token"],
    tokenGuidance:
      "Create a restricted API key in Stripe (Developers, API keys) with read access and paste it (rk_live_ or rk_test_).",
    validate: validateStripe,
  },
  intercom: {
    provider: ExternalProvider.INTERCOM,
    connectorKey: "intercom",
    credentialType: CredentialType.INTERCOM_OAUTH,
    accountKind: ProviderAccountKind.INTERCOM_WORKSPACE,
    externalAccountId: "intercom",
    accountUrl: "https://app.intercom.com",
    displayName: "Intercom",
    credentialFields: ["token"],
    tokenGuidance:
      "Create an app in the Intercom Developer Hub and paste its Access Token (Configure, Authentication).",
    validate: validateIntercom,
  },
  calendly: {
    provider: ExternalProvider.CALENDLY,
    connectorKey: "calendly",
    credentialType: CredentialType.CALENDLY_OAUTH,
    accountKind: ProviderAccountKind.CALENDLY_USER,
    externalAccountId: "calendly",
    accountUrl: "https://calendly.com",
    displayName: "Calendly",
    credentialFields: ["token"],
    tokenGuidance:
      "Create a personal access token in Calendly (Integrations, API & webhooks) and paste it.",
    validate: validateCalendly,
  },
  hubspot: {
    provider: ExternalProvider.HUBSPOT,
    connectorKey: "hubspot",
    credentialType: CredentialType.HUBSPOT_OAUTH,
    accountKind: ProviderAccountKind.HUBSPOT_CRM,
    externalAccountId: "hubspot",
    accountUrl: "https://app.hubspot.com",
    displayName: "HubSpot",
    credentialFields: ["token"],
    tokenGuidance:
      "Create a private app in HubSpot (Settings, Integrations, Private Apps) with CRM read scopes and paste its access token (pat-).",
    validate: validateHubSpot,
  },
  jira: {
    provider: ExternalProvider.JIRA,
    connectorKey: "jira",
    credentialType: CredentialType.JIRA_OAUTH,
    accountKind: ProviderAccountKind.JIRA_SITE,
    externalAccountId: "jira",
    accountUrl: "https://www.atlassian.com",
    displayName: "Jira",
    credentialFields: ["email", "apiToken", "siteUrl"],
    tokenGuidance:
      "Create an API token at id.atlassian.com/manage-profile/security/api-tokens, then paste your Atlassian email, the API token, and your site URL (https://your-team.atlassian.net).",
    validate: validateJira,
  },
  zoom: {
    provider: ExternalProvider.ZOOM,
    connectorKey: "zoom",
    credentialType: CredentialType.ZOOM_OAUTH,
    accountKind: ProviderAccountKind.ZOOM_USER,
    externalAccountId: "zoom",
    accountUrl: "https://zoom.us",
    displayName: "Zoom",
    credentialFields: ["accountId", "clientId", "clientSecret"],
    tokenGuidance:
      "Create a Server-to-Server OAuth app in the Zoom Marketplace with cloud_recording read scopes, then paste its Account ID, Client ID, and Client Secret.",
    validate: validateZoom,
  },
  paperclip: {
    provider: ExternalProvider.PAPERCLIP,
    connectorKey: "paperclip",
    credentialType: CredentialType.PAPERCLIP_TOKEN,
    accountKind: ProviderAccountKind.PAPERCLIP_COMPANY,
    externalAccountId: "paperclip",
    accountUrl: "https://paperclip.ing",
    displayName: "Paperclip",
    credentialFields: ["token", "baseUrl", "companyId"],
    tokenGuidance:
      "Paste a board-minted Paperclip read token, your Paperclip base URL (host or IP, e.g. http://100.116.156.44:3100), and the companyId whose issues to ingest.",
    validate: validatePaperclip,
  },
} satisfies Record<string, ByoTokenDescriptor>;

// Validate() failures that describe the CONNECTION (a bad / unreachable base URL), not the credential.
// These are already operator-actionable, so the connect wrapper surfaces them verbatim instead of the
// generic "<provider> credential could not be validated" guidance (CON-99 BUG-2). Add a provider's
// connection-level error codes here as new multi-field (base-URL-carrying) connectors land.
const PASSTHROUGH_CONNECT_ERROR_CODES = new Set<string>([
  "PAPERCLIP_BASE_URL_INVALID",
  "PAPERCLIP_BASE_URL_UNREACHABLE",
  "JIRA_SITE_URL_INVALID",
]);

// Clamp a validate()/transport statusHint into the 4xx client-error band for a BYO connect failure
// (CON-99 BUG-1). A credential or base URL the operator pasted that fails validation is a CLIENT problem,
// so this route must never emit:
//   - HTTP 401: reserved for the operator's OWN session auth on ConnectAI's API. The console's global
//     re-auth hook turns ANY 401 into a /login redirect, which hides the card's inline error.
//   - a 5xx: reads as a server bug, and the API adapter strips the message body on 5xx.
// An upstream auth rejection (401/403) and any non-4xx (5xx, 0/timeout, or undefined) become 422; an
// existing 4xx that is not an auth rejection (400/404/409/422/429) is kept as-is.
function clampToClientError(statusHint: number | undefined): number {
  if (
    typeof statusHint === "number" &&
    statusHint >= 400 &&
    statusHint <= 499 &&
    statusHint !== 401 &&
    statusHint !== 403
  ) {
    return statusHint;
  }
  return 422;
}

export type ByoTokenProviderKey = keyof typeof BYO_TOKEN_PROVIDERS;

export const BYO_TOKEN_PROVIDER_KEYS = Object.keys(
  BYO_TOKEN_PROVIDERS,
) as ByoTokenProviderKey[];

export function isByoTokenProvider(value: string): value is ByoTokenProviderKey {
  return Object.prototype.hasOwnProperty.call(BYO_TOKEN_PROVIDERS, value);
}

const SOURCE = "connect-with-token-route";

// Backward-compatible single-token entry point (the 6 CON-31 providers). Maps the pasted token to the
// generic { token } credential map and delegates to connectProviderWithCredentials.
export async function connectProviderWithToken(
  prisma: PrismaClient,
  args: {
    workspaceId: string;
    provider: ByoTokenProviderKey;
    token: string;
    fetcher?: typeof fetch;
    saveCredentialFn?: typeof saveCredential;
  },
): Promise<AppResult<ConnectWithTokenResult>> {
  const { token, ...rest } = args;
  return connectProviderWithCredentials(prisma, {
    ...rest,
    credentials: { token },
  });
}

export async function connectProviderWithCredentials(
  prisma: PrismaClient,
  args: {
    workspaceId: string;
    provider: ByoTokenProviderKey;
    // The operator-supplied credential map. Single-token providers pass { token }; multi-field
    // providers (Jira, Zoom) pass their declared keys. Request-only: never echoed, vault-only at rest.
    credentials: Record<string, string>;
    fetcher?: typeof fetch;
    saveCredentialFn?: typeof saveCredential;
  },
): Promise<AppResult<ConnectWithTokenResult>> {
  const descriptor = BYO_TOKEN_PROVIDERS[args.provider];
  if (!descriptor) {
    return err({
      code: "BYO_TOKEN_PROVIDER_UNSUPPORTED",
      message: `Provider ${JSON.stringify(args.provider)} does not support BYO-token onboarding.`,
      statusHint: 400,
    });
  }

  // DEMO-CONNECT MODE (CON-91, env-gated by COBRAIN_DEMO_CONNECT_MOCK=1, NEVER in prod): skip live
  // credential validation + the vault entirely and mark the connector READY against the seeded corpus.
  // The operator can paste anything (no field-presence check) and the tile flips green on camera. Inert
  // when the flag is unset: control falls through to the live validate-then-vault path below.
  if (isDemoConnectMockEnabled()) {
    const { workspaceId } = args;
    return runWithWorkspace(workspaceId, async (): Promise<AppResult<ConnectWithTokenResult>> => {
      const provisioned = await provisionDemoProviderConnection(prisma, {
        workspaceId,
        provider: descriptor.provider,
        accountKind: descriptor.accountKind,
        accountLabel: descriptor.displayName,
        accountUrl: descriptor.accountUrl,
        accounts: [
          { externalAccountId: descriptor.externalAccountId, displayName: descriptor.displayName },
        ],
      });
      if (!provisioned.brainConnectionId) {
        return err({
          code: `${descriptor.connectorKey.toUpperCase()}_CONNECTOR_TYPE_MISSING`,
          message: `The ${descriptor.displayName} connector type is not seeded.`,
          statusHint: 500,
        });
      }
      return ok({
        provider: descriptor.provider,
        status: "READY",
        providerConnectionId: provisioned.providerConnectionId,
        brainConnectionId: provisioned.brainConnectionId,
      });
    });
  }

  // Trim every declared field and require each to be non-empty before any live ping. A missing field is
  // an operator error (400), surfaced with the same paste guidance as an invalid credential.
  const creds: Record<string, string> = {};
  for (const field of descriptor.credentialFields) {
    const value = (args.credentials[field] ?? "").trim();
    if (value.length === 0) {
      return err({
        code: "BYO_TOKEN_REQUIRED",
        message:
          descriptor.credentialFields.length === 1
            ? `A ${descriptor.displayName} token is required.`
            : `${descriptor.displayName} requires ${descriptor.credentialFields.join(", ")}.`,
        statusHint: 400,
      });
    }
    creds[field] = value;
  }

  // Validate the credential with a live ping FIRST: reject invalid creds rather than vault a dead
  // credential. Nothing is written to the vault or the database before this succeeds.
  const validated = await descriptor.validate({
    creds,
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  });
  if (!validated.ok) {
    // CON-99: shape the validate() failure into a SAFE, operator-facing connect error. statusHint is
    // always clamped into the 4xx band and never 401 (see clampToClientError). A connection-level error
    // (bad / unreachable base URL) is surfaced verbatim so the card shows the specific reason (BUG-2);
    // everything else (an auth rejection, a transport fault) becomes the generic token guidance (BUG-1).
    const statusHint = clampToClientError(validated.error.statusHint);
    if (PASSTHROUGH_CONNECT_ERROR_CODES.has(validated.error.code)) {
      return err({ code: validated.error.code, message: validated.error.message, statusHint });
    }
    return err({
      code: `${descriptor.connectorKey.toUpperCase()}_TOKEN_INVALID`,
      message: `The ${descriptor.displayName} credential could not be validated. ${descriptor.tokenGuidance}`,
      statusHint,
    });
  }
  const payload = validated.data;

  const { workspaceId } = args;
  const { displayName, accountUrl, externalAccountId } = descriptor;
  const storeCredential = args.saveCredentialFn ?? saveCredential;

  return runWithWorkspace(workspaceId, async (): Promise<AppResult<ConnectWithTokenResult>> => {
    // saveCredential upserts the Credential metadata row + writes the token payload to the vault.
    const credential = await storeCredential(
      workspaceId,
      `${descriptor.connectorKey}:default`,
      descriptor.credentialType,
      payload,
    );

    const connection = await prisma.providerConnection.upsert({
      where: { workspaceId_provider: { workspaceId, provider: descriptor.provider } },
      create: {
        workspaceId,
        provider: descriptor.provider,
        status: "READY",
        accountLabel: displayName,
        accountUrl,
        credentialId: credential.id,
        metadata: { source: SOURCE },
      },
      update: {
        status: "READY",
        accountLabel: displayName,
        accountUrl,
        credentialId: credential.id,
        metadata: { source: SOURCE },
      },
      select: { id: true },
    });

    // ProviderAccount: workspace-scoped findFirst + update-by-id / create (os-0 split, no upsert on
    // the workspaceId-less connectionId_kind_externalAccountId key).
    const existing = await prisma.providerAccount.findFirst({
      where: {
        workspaceId,
        connectionId: connection.id,
        kind: descriptor.accountKind,
        externalAccountId,
      },
      select: { id: true },
    });
    if (existing) {
      await prisma.providerAccount.update({
        where: { id_workspaceId: { id: existing.id, workspaceId } },
        data: {
          credentialId: credential.id,
          status: "READY",
          displayName,
          accountUrl,
          metadata: { source: SOURCE },
          lastError: null,
        },
      });
    } else {
      await prisma.providerAccount.create({
        data: {
          workspaceId,
          connectionId: connection.id,
          credentialId: credential.id,
          provider: descriptor.provider,
          kind: descriptor.accountKind,
          status: "READY",
          externalAccountId,
          displayName,
          accountUrl,
          metadata: { source: SOURCE },
          lastError: null,
        },
      });
    }

    // Ensure the brain Connection (READY) so the generic sync tick picks it up.
    const connectorType = await prisma.connectorType.findUnique({
      where: { key: descriptor.connectorKey },
      select: { id: true },
    });
    if (!connectorType) {
      return err({
        code: `${descriptor.connectorKey.toUpperCase()}_CONNECTOR_TYPE_MISSING`,
        message: `The ${descriptor.displayName} connector type is not seeded.`,
        statusHint: 500,
      });
    }
    const existingConn = await prisma.connection.findFirst({
      where: { workspaceId, connectorTypeId: connectorType.id },
      select: { id: true },
    });
    let brainConnectionId: string;
    if (existingConn) {
      await prisma.connection.updateMany({
        where: { id: existingConn.id, workspaceId },
        data: { status: "READY" },
      });
      brainConnectionId = existingConn.id;
    } else {
      const created = await prisma.connection.create({
        data: { workspaceId, connectorTypeId: connectorType.id, status: "READY", config: {} },
        select: { id: true },
      });
      brainConnectionId = created.id;
    }

    return ok({
      provider: descriptor.provider,
      status: "READY",
      providerConnectionId: connection.id,
      brainConnectionId,
    });
  });
}
