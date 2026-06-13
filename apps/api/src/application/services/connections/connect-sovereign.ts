// Sovereign connect onboarding service (CON-32, Option E of the self-host credential plan).
//
// Option D (connect-with-token.ts) cannot connect Google or Microsoft: those providers do not hand a
// user a long-lived API token to paste. Their sovereign primitive is an ADMIN-PROVISIONED TENANT
// credential that lives entirely in the customer's OWN cloud tenant (zero per-user OAuth, zero
// ConnectAI-owned OAuth app):
//   - Google Workspace: a service account the admin created in their own GCP project, granted
//     domain-wide delegation (DWD). One SA key impersonates any selected mailbox (`subject`).
//   - Microsoft 365: an app the admin registered in their own Entra tenant with admin-consented
//     application permissions. App-only (client-credentials) reads tenant-wide; the user is named at the
//     Graph path layer (/users/{id}).
//
// This service is the HTTP-facing connect keystone over the token-mint primitives in
// `@connectai/connections` (oauth/sovereign.ts): it (1) validates the credential LIVE (mint a token,
// make one read call) BEFORE anything is written, rejecting a misconfigured DWD grant / missing admin
// consent at connect time rather than at first ingest; then (2) vaults the credential and provisions the
// READY ProviderConnection + one ProviderAccount per selected mailbox/user + the brain Connection, so
// the generic sync loop (resolveLiveConnector -> server-connectors / microsoft-365 sovereign branch)
// ingests each selected user. The credential is SHARED across the per-user accounts (one cred_<id>).
//
// CREDENTIAL SHAPE / RESOLUTION: the vault payload is the SovereignGoogleCredential /
// SovereignMicrosoftCredential shape that the sync resolution path already safeParses ahead of the OAuth
// shape (server-connectors.ts resolveAccountSecret, microsoft-365/server.ts). We reuse the existing
// GMAIL_OAUTH / MICROSOFT_365_OAUTH CredentialType values: resolution discriminates by credential SHAPE
// (safeParse), not by CredentialType, so no new enum value is needed.
//
// PRIVACY (database.md section 5): the SA private key and the M365 client secret are crown-jewel
// credentials. They live ONLY in the vault under cred_<id>; the DB row holds metadata only, never the
// credential, never in logs. They are request-only and never echoed back. A broad tenant credential
// widens blast radius, so SOVEREIGN.md carries the mandated least-scope + key-rotation guidance
// (database.md section 7). No em dashes (CLAUDE.md).
//
// TENANCY: every write runs inside runWithWorkspace so the $extends default-deny backstop sees the active
// tenant. workspaceId is the session-bound tenant (req.workspaceId, SR-1), never client input.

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
  mintGoogleImpersonatedToken,
  mintMicrosoftAppOnlyToken,
  listMicrosoftTenantUsers,
  GoogleServiceAccountKeySchema,
  type GoogleServiceAccountKey,
  type DirectoryUser,
} from "@connectai/connections";
import {
  ensureBrainConnection,
  type EnsureBrainConnectionLogger,
} from "./ensure-brain-connection.js";
import {
  isDemoConnectMockEnabled,
  provisionDemoProviderConnection,
} from "./demo-connect-mock.js";

const SOURCE = "connect-sovereign-route";

// Least-scope read defaults (database.md section 7). Never request write/send/modify scopes for a
// read-only brain. The admin must grant exactly these in the DWD config; we request no more.
const DEFAULT_GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
] as const;

export type ConnectSovereignResult = {
  // The ExternalProvider enum value(s) connected, comma-joined (Google connects GMAIL + GOOGLE_CALENDAR).
  provider: string;
  status: "READY";
  // One account per selected mailbox/user, summed across the provisioned providers.
  accountsCreated: number;
  providerConnectionIds: string[];
  // Brain Connection ids the caller must enqueue for cold-start sync.
  brainConnectionIds: string[];
};

// A logger the provisioning needs (ensureBrainConnection logs the unseeded-catalog sad path loudly).
type SovereignLogger = EnsureBrainConnectionLogger;

const noopLogger: SovereignLogger = { error() {} };

// ---------------------------------------------------------------------------------------------------
// Shared provisioning: one ProviderConnection + N per-subject ProviderAccounts + the brain Connection.
// ---------------------------------------------------------------------------------------------------

type SubjectAccount = { externalAccountId: string; displayName: string };

// Provision (idempotently) one ProviderConnection for `provider` plus one READY ProviderAccount per
// subject, all pointing at the shared `credentialId`, then ensure the brain Connection. Mirrors the
// OAuth callback provisioning (os-0 findFirst + update/create split, no workspaceId-less upsert key).
async function provisionProvider(
  prisma: PrismaClient,
  args: {
    workspaceId: string;
    provider: ExternalProvider;
    kind: ProviderAccountKind;
    credentialId: string;
    connectionLabel: string;
    accountUrl: string;
    subjects: SubjectAccount[];
    scopes: string[];
    logger: SovereignLogger;
  },
): Promise<AppResult<{ providerConnectionId: string; brainConnectionId: string }>> {
  const { workspaceId, provider, kind, credentialId, connectionLabel, accountUrl, subjects, scopes } =
    args;

  const connection = await prisma.providerConnection.upsert({
    where: { workspaceId_provider: { workspaceId, provider } },
    create: {
      workspaceId,
      provider,
      status: "READY",
      accountLabel: connectionLabel,
      accountUrl,
      credentialId,
      metadata: { source: SOURCE },
    },
    update: {
      status: "READY",
      accountLabel: connectionLabel,
      accountUrl,
      credentialId,
      metadata: { source: SOURCE },
    },
    select: { id: true },
  });

  for (const subject of subjects) {
    const existing = await prisma.providerAccount.findFirst({
      where: { workspaceId, connectionId: connection.id, kind, externalAccountId: subject.externalAccountId },
      select: { id: true },
    });
    if (existing) {
      await prisma.providerAccount.update({
        where: { id_workspaceId: { id: existing.id, workspaceId } },
        data: {
          credentialId,
          status: "READY",
          displayName: subject.displayName,
          accountUrl,
          metadata: { source: SOURCE, scopes },
          lastError: null,
        },
      });
    } else {
      await prisma.providerAccount.create({
        data: {
          workspaceId,
          connectionId: connection.id,
          credentialId,
          provider,
          kind,
          status: "READY",
          externalAccountId: subject.externalAccountId,
          displayName: subject.displayName,
          accountUrl,
          metadata: { source: SOURCE, scopes },
          lastError: null,
        },
      });
    }
  }

  const brainConnectionId = await ensureBrainConnection(prisma, {
    workspaceId,
    provider,
    logger: args.logger,
  });
  if (!brainConnectionId) {
    return err({
      code: "SOVEREIGN_CONNECTOR_TYPE_MISSING",
      message: `The ${provider} connector type is not seeded (run db:seed:catalog).`,
      statusHint: 500,
    });
  }
  return ok({ providerConnectionId: connection.id, brainConnectionId });
}

// ---------------------------------------------------------------------------------------------------
// Google Workspace: service account + domain-wide delegation
// ---------------------------------------------------------------------------------------------------

// One impersonated read call to confirm the DWD grant actually works for the ingest scope (the mint
// alone proves the key signs + the subject resolves; a read proves the scope is consented). Gmail when a
// gmail scope is granted, otherwise the primary calendar.
async function googleReadProbe(args: {
  accessToken: string;
  subject: string;
  scopes: string[];
  fetcher: typeof fetch;
}): Promise<AppResult<true>> {
  const usesGmail = args.scopes.some((s) => s.includes("gmail"));
  const url = usesGmail
    ? "https://gmail.googleapis.com/gmail/v1/users/me/profile"
    : "https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=1";
  let response: Response;
  try {
    response = await args.fetcher(url, {
      headers: { authorization: `Bearer ${args.accessToken}`, accept: "application/json" },
    });
  } catch (cause) {
    return err({
      code: "SOVEREIGN_GOOGLE_READ_FAILED",
      message: cause instanceof Error ? cause.message : "Google read probe failed",
      statusHint: 502,
    });
  }
  if (!response.ok) {
    return err({
      code: "SOVEREIGN_GOOGLE_READ_REJECTED",
      message: `Google read probe for ${args.subject} returned HTTP ${response.status}. Confirm the DWD scope grant covers the ingested APIs.`,
      statusHint: 502,
    });
  }
  return ok(true);
}

export async function connectSovereignGoogle(
  prisma: PrismaClient,
  args: {
    workspaceId: string;
    serviceAccountKey: unknown;
    subjects: string[];
    scopes?: string[];
    fetcher?: typeof fetch;
    saveCredentialFn?: typeof saveCredential;
    logger?: SovereignLogger;
  },
): Promise<AppResult<ConnectSovereignResult>> {
  const fetcher = args.fetcher ?? fetch;
  const logger = args.logger ?? noopLogger;

  // DEMO-CONNECT MODE (CON-91, env-gated by COBRAIN_DEMO_CONNECT_MOCK=1, NEVER in prod): skip the live
  // service-account mint + read probe + vault and mark BOTH Gmail and Calendar READY against the seeded
  // corpus. The operator can upload any file / pick any mailbox on camera and both tiles flip green.
  // Inert when the flag is unset: control falls through to the live mint-then-vault path below.
  if (isDemoConnectMockEnabled()) {
    const { workspaceId } = args;
    const subjects = dedupeNonEmpty(args.subjects);
    const accounts = (subjects.length > 0 ? subjects : ["demo"]).map((s) => ({
      externalAccountId: s,
      displayName: s,
    }));
    const plans: Array<{ provider: ExternalProvider; kind: ProviderAccountKind }> = [
      { provider: ExternalProvider.GMAIL, kind: ProviderAccountKind.GMAIL_MAILBOX },
      { provider: ExternalProvider.GOOGLE_CALENDAR, kind: ProviderAccountKind.GOOGLE_CALENDAR },
    ];
    return runWithWorkspace(workspaceId, async (): Promise<AppResult<ConnectSovereignResult>> => {
      const providerConnectionIds: string[] = [];
      const brainConnectionIds: string[] = [];
      const providers: string[] = [];
      let accountsCreated = 0;
      for (const plan of plans) {
        const provisioned = await provisionDemoProviderConnection(prisma, {
          workspaceId,
          provider: plan.provider,
          accountKind: plan.kind,
          accountLabel: "Google Workspace (sovereign)",
          accountUrl: "https://workspace.google.com",
          accounts,
          logger,
        });
        if (!provisioned.brainConnectionId) {
          return err({
            code: "SOVEREIGN_CONNECTOR_TYPE_MISSING",
            message: `The ${plan.provider} connector type is not seeded (run db:seed:catalog).`,
            statusHint: 500,
          });
        }
        providerConnectionIds.push(provisioned.providerConnectionId);
        brainConnectionIds.push(provisioned.brainConnectionId);
        providers.push(plan.provider);
        accountsCreated += accounts.length;
      }
      return ok({
        provider: providers.join(","),
        status: "READY",
        accountsCreated,
        providerConnectionIds,
        brainConnectionIds,
      });
    });
  }

  const keyParse = GoogleServiceAccountKeySchema.safeParse(args.serviceAccountKey);
  if (!keyParse.success) {
    return err({
      code: "SOVEREIGN_GOOGLE_KEY_MALFORMED",
      message:
        "The service account key is not a valid JSON key file (need at least client_email and private_key).",
      statusHint: 400,
    });
  }
  const serviceAccountKey: GoogleServiceAccountKey = keyParse.data;

  const subjects = dedupeNonEmpty(args.subjects);
  if (subjects.length === 0) {
    return err({
      code: "SOVEREIGN_GOOGLE_SUBJECTS_REQUIRED",
      message: "Select at least one mailbox to ingest.",
      statusHint: 400,
    });
  }

  const scopes =
    args.scopes && args.scopes.length > 0 ? dedupeNonEmpty(args.scopes) : [...DEFAULT_GOOGLE_SCOPES];

  // VALIDATE LIVE before any write: mint an impersonated token for the first subject, then one read.
  const minted = await mintGoogleImpersonatedToken({
    serviceAccountKey,
    subject: subjects[0]!,
    scopes,
    fetcher,
  });
  if (!minted.ok) return minted;
  const probe = await googleReadProbe({
    accessToken: minted.data.accessToken,
    subject: subjects[0]!,
    scopes,
    fetcher,
  });
  if (!probe.ok) return probe;

  const { workspaceId } = args;
  const storeCredential = args.saveCredentialFn ?? saveCredential;
  const usesGmail = scopes.some((s) => s.includes("gmail"));
  const usesCalendar = scopes.some((s) => s.includes("calendar"));

  return runWithWorkspace(workspaceId, async (): Promise<AppResult<ConnectSovereignResult>> => {
    const credential = await storeCredential(
      workspaceId,
      "google:sovereign",
      CredentialType.GMAIL_OAUTH,
      { kind: "google-service-account", serviceAccountKey, subjects, scopes },
    );

    const subjectAccounts: SubjectAccount[] = subjects.map((s) => ({
      externalAccountId: s,
      displayName: s,
    }));

    const providerConnectionIds: string[] = [];
    const brainConnectionIds: string[] = [];
    const providers: string[] = [];
    let accountsCreated = 0;

    // One SA key drives both Gmail and Calendar (one credential, two connectors). Provision only the
    // connectors whose scope was actually granted, keeping blast radius to what was consented.
    const plans: Array<{ provider: ExternalProvider; kind: ProviderAccountKind; enabled: boolean }> = [
      { provider: ExternalProvider.GMAIL, kind: ProviderAccountKind.GMAIL_MAILBOX, enabled: usesGmail },
      {
        provider: ExternalProvider.GOOGLE_CALENDAR,
        kind: ProviderAccountKind.GOOGLE_CALENDAR,
        enabled: usesCalendar,
      },
    ];

    for (const plan of plans) {
      if (!plan.enabled) continue;
      const provisioned = await provisionProvider(prisma, {
        workspaceId,
        provider: plan.provider,
        kind: plan.kind,
        credentialId: credential.id,
        connectionLabel: "Google Workspace (sovereign)",
        accountUrl: "https://workspace.google.com",
        subjects: subjectAccounts,
        scopes,
        logger,
      });
      if (!provisioned.ok) return provisioned;
      providerConnectionIds.push(provisioned.data.providerConnectionId);
      brainConnectionIds.push(provisioned.data.brainConnectionId);
      providers.push(plan.provider);
      accountsCreated += subjectAccounts.length;
    }

    return ok({
      provider: providers.join(","),
      status: "READY",
      accountsCreated,
      providerConnectionIds,
      brainConnectionIds,
    });
  });
}

// ---------------------------------------------------------------------------------------------------
// Microsoft 365: tenant app registration + admin consent (app-only)
// ---------------------------------------------------------------------------------------------------

export async function connectSovereignMicrosoft(
  prisma: PrismaClient,
  args: {
    workspaceId: string;
    tenantId: string;
    clientId: string;
    clientSecret: string;
    userIds: string[];
    fetcher?: typeof fetch;
    saveCredentialFn?: typeof saveCredential;
    logger?: SovereignLogger;
  },
): Promise<AppResult<ConnectSovereignResult>> {
  const fetcher = args.fetcher ?? fetch;
  const logger = args.logger ?? noopLogger;

  const tenantId = args.tenantId.trim();
  const clientId = args.clientId.trim();
  const clientSecret = args.clientSecret.trim();
  if (!tenantId || !clientId || !clientSecret) {
    return err({
      code: "SOVEREIGN_MS_CONFIG_REQUIRED",
      message: "tenantId, clientId, and clientSecret are all required.",
      statusHint: 400,
    });
  }

  const userIds = dedupeNonEmpty(args.userIds);
  if (userIds.length === 0) {
    return err({
      code: "SOVEREIGN_MS_USERS_REQUIRED",
      message: "Select at least one user to ingest.",
      statusHint: 400,
    });
  }

  // VALIDATE LIVE before any write: mint an app-only token, then one Graph read.
  const minted = await mintMicrosoftAppOnlyToken({ tenantId, clientId, clientSecret, fetcher });
  if (!minted.ok) return minted;
  const probe = await listMicrosoftTenantUsers({ accessToken: minted.data.accessToken, limit: 1, fetcher });
  if (!probe.ok) return probe;

  const { workspaceId } = args;
  const storeCredential = args.saveCredentialFn ?? saveCredential;

  return runWithWorkspace(workspaceId, async (): Promise<AppResult<ConnectSovereignResult>> => {
    const credential = await storeCredential(
      workspaceId,
      "microsoft-365:sovereign",
      CredentialType.MICROSOFT_365_OAUTH,
      { kind: "microsoft-365-app", tenantId, clientId, clientSecret, userIds },
    );

    const provisioned = await provisionProvider(prisma, {
      workspaceId,
      provider: ExternalProvider.MICROSOFT_365,
      kind: ProviderAccountKind.MICROSOFT_365_USER,
      credentialId: credential.id,
      connectionLabel: "Microsoft 365 (sovereign)",
      accountUrl: "https://portal.office.com",
      subjects: userIds.map((u) => ({ externalAccountId: u, displayName: u })),
      scopes: [],
      logger,
    });
    if (!provisioned.ok) return provisioned;

    return ok({
      provider: ExternalProvider.MICROSOFT_365,
      status: "READY",
      accountsCreated: userIds.length,
      providerConnectionIds: [provisioned.data.providerConnectionId],
      brainConnectionIds: [provisioned.data.brainConnectionId],
    });
  });
}

// ---------------------------------------------------------------------------------------------------
// Enumeration: list selectable tenant users for the connect UI (the console selects, then connects).
// ---------------------------------------------------------------------------------------------------

// Mint an app-only token from the supplied tenant credential and list the tenant's users so the console
// can present the selection step BEFORE committing the connect. No write happens here. (Google mailbox
// enumeration via the Admin SDK Directory API is a CON-32 follow-up, see SOVEREIGN.md.)
export async function enumerateSovereignMicrosoftUsers(args: {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  limit?: number;
  fetcher?: typeof fetch;
}): Promise<AppResult<DirectoryUser[]>> {
  const fetcher = args.fetcher ?? fetch;
  const tenantId = args.tenantId.trim();
  const clientId = args.clientId.trim();
  const clientSecret = args.clientSecret.trim();
  if (!tenantId || !clientId || !clientSecret) {
    return err({
      code: "SOVEREIGN_MS_CONFIG_REQUIRED",
      message: "tenantId, clientId, and clientSecret are all required.",
      statusHint: 400,
    });
  }
  const minted = await mintMicrosoftAppOnlyToken({ tenantId, clientId, clientSecret, fetcher });
  if (!minted.ok) return minted;
  return listMicrosoftTenantUsers({
    accessToken: minted.data.accessToken,
    ...(args.limit ? { limit: args.limit } : {}),
    fetcher,
  });
}

function dedupeNonEmpty(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const v = raw.trim();
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}
