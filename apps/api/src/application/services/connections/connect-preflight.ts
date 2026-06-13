// Sovereign-connect PREFLIGHT / self-test (CON-73, spun out of the CON-63 pivot).
//
// The sovereign connect services (connect-sovereign.ts) already validate a credential LIVE before they
// write: mint a token, make one read. But that validation is (a) bundled into the connect (you cannot
// re-run it for an already-saved connection that silently broke later) and (b) deliberately thin: the
// Google probe reads a Gmail PROFILE or a calendar LIST, and the Microsoft probe reads /users
// (directory). Reading /users proves the app has Directory/User.Read.All, NOT that it has Mail.Read or
// Calendars.Read on the TARGET mailbox; a profile read does not prove the per-API DWD scope grant. So an
// admin whose Mail.Read consent or whose gmail.readonly DWD grant is missing connects "successfully" and
// only discovers the gap when real ingest silently returns nothing.
//
// This module is the standalone, RE-RUNNABLE self-test: for the configured tenant it mints a REAL token
// and makes the REAL minimal read that proves EACH ingested capability independently (one Gmail message
// list + one calendar event for Google; one mailbox message + one calendar event for the target M365
// user), and reports a per-capability pass/fail with an ACTIONABLE, scope-specific remediation (which
// DWD scope to grant, which application permission to admin-consent, key invalid, subject rejected).
//
// CONTRACT: a failed self-test is NOT an HTTP error. The endpoint returns 200 with a report whose
// `ok:false` carries the per-check failures, because a misconfiguration is a SUCCESSFUL diagnostic, not
// a server fault. (The connect endpoints, by contrast, 502 on probe failure because they abort the
// write.) The controller maps only a malformed REQUEST (e.g. unparseable SA key) to a 400.
//
// PRIVACY (database.md sections 2 + 5): the reads fetch ids only ($select=id / maxResults=1) and this
// module records pass/fail + HTTP status ONLY. No message body, subject line, sender, or event detail
// ever enters the report. The SA private key / client secret are request-only (mirrors the
// sovereign/microsoft/users enumerate endpoint already shipped in CON-32); they are passed transiently,
// never persisted on this path, never logged, never echoed back. The echoed `subject` is the same value
// the caller supplied, not newly disclosed PII. No em dashes (CLAUDE.md).
//
// SECURITY POSTURE: this matches the EXISTING, reviewed sovereign enumerate endpoint
// (enumerateSovereignMicrosoftUsers): authRequired + session-scoped, credential-in-body, outbound mint
// against the customer's own tenant. It introduces no new auth/secret posture; it adds read probes
// against the same minted token.

import { err, type AppResult } from "@connectai/result";
import {
  mintGoogleImpersonatedToken,
  mintMicrosoftAppOnlyToken,
  GoogleServiceAccountKeySchema,
  type GoogleServiceAccountKey,
} from "@connectai/connections";

// Least-scope read defaults, identical to connect-sovereign.ts (database.md section 7): never request a
// write/send/modify scope for a read-only brain.
const GMAIL_READ_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const CALENDAR_READ_SCOPE = "https://www.googleapis.com/auth/calendar.readonly";
const DEFAULT_GOOGLE_SCOPES = [GMAIL_READ_SCOPE, CALENDAR_READ_SCOPE] as const;

// ---------------------------------------------------------------------------------------------------
// Report shape (the structured self-test the connect UI renders)
// ---------------------------------------------------------------------------------------------------

export type PreflightCheckStatus = "PASS" | "FAIL" | "SKIPPED";

export type PreflightCheck = {
  // Stable machine id for the capability under test (the UI keys rows off this).
  id: string;
  // Human label for the row.
  label: string;
  status: PreflightCheckStatus;
  // Machine-readable failure code (an AppError code) when status is FAIL; absent on PASS/SKIPPED.
  code?: string;
  // One-line human summary of the check outcome.
  message: string;
  // Actionable next step for the admin when the check FAILed (which scope to grant, consent to add).
  remediation?: string;
};

export type SovereignPreflightReport = {
  // "GOOGLE" or "MICROSOFT_365".
  provider: string;
  // True only when every non-SKIPPED check PASSed.
  ok: boolean;
  // The mailbox/user the probe impersonated/targeted (echoed verbatim from the request for UI clarity).
  subject: string;
  checks: PreflightCheck[];
};

function reportOk(checks: PreflightCheck[]): boolean {
  return checks.every((c) => c.status !== "FAIL");
}

// ---------------------------------------------------------------------------------------------------
// Read probes (mint already done; these prove the SPECIFIC capability against the live provider)
// ---------------------------------------------------------------------------------------------------

// Make a GET with the minted token and classify the HTTP outcome. Returns { ok:true } on 2xx, or an
// AppError carrying the status. The caller turns that into an actionable, capability-specific message.
async function readProbe(args: {
  url: string;
  accessToken: string;
  failedCode: string;
  rejectedCode: string;
  fetcher: typeof fetch;
}): Promise<AppResult<{ status: number }>> {
  let response: Response;
  try {
    response = await args.fetcher(args.url, {
      headers: { authorization: `Bearer ${args.accessToken}`, accept: "application/json" },
    });
  } catch (cause) {
    return err({
      code: args.failedCode,
      message: cause instanceof Error ? cause.message : "read probe request failed",
      statusHint: 502,
    });
  }
  if (!response.ok) {
    return err({
      code: args.rejectedCode,
      message: `read probe returned HTTP ${response.status}`,
      statusHint: 502,
      details: String(response.status),
    });
  }
  return { ok: true, data: { status: response.status } };
}

// ---------------------------------------------------------------------------------------------------
// Google Workspace: service account + domain-wide delegation, per-capability mint + read
// ---------------------------------------------------------------------------------------------------

const GMAIL_MESSAGES_URL =
  "https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=1";
const CALENDAR_EVENTS_URL =
  "https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=1";

// Run one capability check: mint a token scoped to JUST this capability's DWD scope (so a rejected mint
// pinpoints which scope's grant is missing rather than failing the whole set), then do the minimal read.
async function googleCapabilityCheck(args: {
  id: string;
  label: string;
  scope: string;
  readUrl: string;
  serviceAccountKey: GoogleServiceAccountKey;
  subject: string;
  fetcher: typeof fetch;
}): Promise<PreflightCheck> {
  const minted = await mintGoogleImpersonatedToken({
    serviceAccountKey: args.serviceAccountKey,
    subject: args.subject,
    scopes: [args.scope],
    fetcher: args.fetcher,
  });
  if (!minted.ok) {
    const remediation =
      minted.error.code === "SOVEREIGN_GOOGLE_KEY_INVALID"
        ? "The service account private key could not sign the token. Re-download the JSON key from the GCP service account and upload it again."
        : `Grant domain-wide delegation for ${args.scope} to the service account's client id (Admin console > Security > API controls > Domain-wide delegation), and confirm ${args.subject} is a real user in this Workspace domain.`;
    return {
      id: args.id,
      label: args.label,
      status: "FAIL",
      code: minted.error.code,
      message: `Token mint for ${args.scope} failed (${minted.error.code}).`,
      remediation,
    };
  }

  const read = await readProbe({
    url: args.readUrl,
    accessToken: minted.data.accessToken,
    failedCode: "SOVEREIGN_GOOGLE_READ_FAILED",
    rejectedCode: "SOVEREIGN_GOOGLE_READ_REJECTED",
    fetcher: args.fetcher,
  });
  if (!read.ok) {
    const status = typeof read.error.details === "string" ? read.error.details : "";
    const remediation =
      status === "403"
        ? `${args.scope} is not authorized for ${args.subject}. Confirm the scope is on the DWD grant AND that the underlying Google API is enabled in the service account's GCP project.`
        : status === "404"
          ? `${args.subject} has no mailbox/calendar for ${args.scope}, or is not a provisioned Workspace user.`
          : `The read probe for ${args.scope} failed (HTTP ${status || "error"}). Re-check the DWD grant and that ${args.subject} is reachable.`;
    return {
      id: args.id,
      label: args.label,
      status: "FAIL",
      code: read.error.code,
      message: `Minted a token but the minimal read for ${args.scope} failed.`,
      remediation,
    };
  }

  return {
    id: args.id,
    label: args.label,
    status: "PASS",
    message: `Minted an impersonated token for ${args.subject} and read ${args.label.toLowerCase()} successfully.`,
  };
}

export async function preflightSovereignGoogle(args: {
  serviceAccountKey: unknown;
  subject: string;
  scopes?: string[];
  fetcher?: typeof fetch;
}): Promise<AppResult<SovereignPreflightReport>> {
  const fetcher = args.fetcher ?? fetch;
  const subject = args.subject.trim();
  if (!subject) {
    return err({
      code: "SOVEREIGN_GOOGLE_SUBJECT_REQUIRED",
      message: "A mailbox to self-test (the impersonation subject) is required.",
      statusHint: 400,
    });
  }

  // A malformed key is a bad REQUEST (400), not a failed self-test: there is nothing to probe.
  const keyParse = GoogleServiceAccountKeySchema.safeParse(args.serviceAccountKey);
  if (!keyParse.success) {
    return err({
      code: "SOVEREIGN_GOOGLE_KEY_MALFORMED",
      message:
        "The service account key is not a valid JSON key file (need at least client_email and private_key).",
      statusHint: 400,
    });
  }
  const serviceAccountKey = keyParse.data;

  const scopes =
    args.scopes && args.scopes.length > 0 ? args.scopes : [...DEFAULT_GOOGLE_SCOPES];
  const usesGmail = scopes.some((s) => s.includes("gmail"));
  const usesCalendar = scopes.some((s) => s.includes("calendar"));

  const checks: PreflightCheck[] = [];
  if (usesGmail) {
    checks.push(
      await googleCapabilityCheck({
        id: "gmail_read",
        label: "Gmail message read",
        scope: GMAIL_READ_SCOPE,
        readUrl: GMAIL_MESSAGES_URL,
        serviceAccountKey,
        subject,
        fetcher,
      }),
    );
  }
  if (usesCalendar) {
    checks.push(
      await googleCapabilityCheck({
        id: "calendar_read",
        label: "Calendar event read",
        scope: CALENDAR_READ_SCOPE,
        readUrl: CALENDAR_EVENTS_URL,
        serviceAccountKey,
        subject,
        fetcher,
      }),
    );
  }
  if (checks.length === 0) {
    // No recognized read scope: nothing to prove. Surface it rather than silently passing.
    checks.push({
      id: "scopes",
      label: "Requested scopes",
      status: "FAIL",
      code: "SOVEREIGN_GOOGLE_NO_READ_SCOPE",
      message: "None of the requested scopes map to an ingestable capability (Gmail or Calendar).",
      remediation: `Request at least one of ${GMAIL_READ_SCOPE} or ${CALENDAR_READ_SCOPE}.`,
    });
  }

  return { ok: true, data: { provider: "GOOGLE", ok: reportOk(checks), subject, checks } };
}

// ---------------------------------------------------------------------------------------------------
// Microsoft 365: app-only client-credentials, mint once + per-resource read for the target user
// ---------------------------------------------------------------------------------------------------

const GRAPH_BASE = process.env["MICROSOFT_GRAPH_URL"] ?? "https://graph.microsoft.com/v1.0";

function graphRemediationFor(status: string, permission: string, userId: string): string {
  if (status === "403") {
    return `The ${permission} application permission is not consented for this app. Add ${permission} (Application) in the Entra app registration's API permissions, then click "Grant admin consent".`;
  }
  if (status === "404") {
    return `User ${userId} was not found, has no mailbox, or is unlicensed. Confirm the id/userPrincipalName and that the user has an Exchange/Calendar license.`;
  }
  return `The Graph read for ${permission} failed (HTTP ${status || "error"}). Re-check admin consent and that ${userId} is reachable.`;
}

export async function preflightSovereignMicrosoft(args: {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  userId: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<SovereignPreflightReport>> {
  const fetcher = args.fetcher ?? fetch;
  const tenantId = args.tenantId.trim();
  const clientId = args.clientId.trim();
  const clientSecret = args.clientSecret.trim();
  const userId = args.userId.trim();
  if (!tenantId || !clientId || !clientSecret) {
    return err({
      code: "SOVEREIGN_MS_CONFIG_REQUIRED",
      message: "tenantId, clientId, and clientSecret are all required.",
      statusHint: 400,
    });
  }
  if (!userId) {
    return err({
      code: "SOVEREIGN_MS_USER_REQUIRED",
      message: "A user to self-test is required.",
      statusHint: 400,
    });
  }

  const checks: PreflightCheck[] = [];

  // 1) Mint an app-only token. A rejected mint is a hard stop for the read checks (no token), so they
  // are reported SKIPPED rather than FAIL: the mint failure already names the root cause.
  const minted = await mintMicrosoftAppOnlyToken({ tenantId, clientId, clientSecret, fetcher });
  if (!minted.ok) {
    checks.push({
      id: "token_mint",
      label: "App-only token mint",
      status: "FAIL",
      code: minted.error.code,
      message: `Could not mint an app-only token (${minted.error.code}).`,
      remediation:
        minted.error.code === "SOVEREIGN_MS_CONFIG_MISSING"
          ? "Provide the tenant id, client id, and client secret."
          : "Confirm the tenant id, client id, and client secret are correct, the secret has not expired, and the app has at least one admin-consented application permission.",
    });
    for (const skipped of [
      { id: "mail_read", label: "Mailbox message read" },
      { id: "calendar_read", label: "Calendar event read" },
    ]) {
      checks.push({
        ...skipped,
        status: "SKIPPED",
        message: "Skipped because the token mint failed.",
      });
    }
    return {
      ok: true,
      data: { provider: "MICROSOFT_365", ok: reportOk(checks), subject: userId, checks },
    };
  }
  checks.push({
    id: "token_mint",
    label: "App-only token mint",
    status: "PASS",
    message: "Minted an app-only Graph token against the tenant.",
  });

  // 2) Mailbox read proves Mail.Read (NOT proven by /users). 3) Calendar read proves Calendars.Read.
  const probes: Array<{ id: string; label: string; url: string; permission: string }> = [
    {
      id: "mail_read",
      label: "Mailbox message read",
      url: `${GRAPH_BASE}/users/${encodeURIComponent(userId)}/messages?$top=1&$select=id`,
      permission: "Mail.Read",
    },
    {
      id: "calendar_read",
      label: "Calendar event read",
      url: `${GRAPH_BASE}/users/${encodeURIComponent(userId)}/events?$top=1&$select=id`,
      permission: "Calendars.Read",
    },
  ];
  for (const probe of probes) {
    const read = await readProbe({
      url: probe.url,
      accessToken: minted.data.accessToken,
      failedCode: "SOVEREIGN_MS_READ_FAILED",
      rejectedCode: "SOVEREIGN_MS_READ_REJECTED",
      fetcher,
    });
    if (!read.ok) {
      const status = typeof read.error.details === "string" ? read.error.details : "";
      checks.push({
        id: probe.id,
        label: probe.label,
        status: "FAIL",
        code: read.error.code,
        message: `Minted a token but the ${probe.permission} read for ${userId} failed.`,
        remediation: graphRemediationFor(status, probe.permission, userId),
      });
    } else {
      checks.push({
        id: probe.id,
        label: probe.label,
        status: "PASS",
        message: `Read ${probe.label.toLowerCase()} for ${userId} successfully (${probe.permission} consented).`,
      });
    }
  }

  return {
    ok: true,
    data: { provider: "MICROSOFT_365", ok: reportOk(checks), subject: userId, checks },
  };
}
