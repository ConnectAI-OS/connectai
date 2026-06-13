// Unit: the sovereign-connect preflight / self-test service (CON-73). HERMETIC: a real RSA key (so the
// Google JWT actually signs) + a URL-routing fetcher; no DB, no vault, no network.
//
// This is the standalone, re-runnable diagnostic over the token-mint primitives. It asserts the
// load-bearing behaviors:
//   - a FAILED self-test is a returned report (`data.ok:false`), NOT an AppResult error.
//   - Google: per-scope mint + the matching minimal read; a rejected mint vs a rejected read produce
//     different, actionable, scope-specific remediation.
//   - Microsoft: a rejected mint marks the reads SKIPPED (root cause already named); a mailbox/calendar
//     read 403 is mapped to the SPECIFIC missing application permission (Mail.Read / Calendars.Read).
//   - the reads carry only ids ($select=id / maxResults=1); the report records pass/fail, never content.
//   - input guards (malformed key, missing subject/user, missing tenant fields) are 400 AppResult errors.
// No em dashes (CLAUDE.md).
import { describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import {
  preflightSovereignGoogle,
  preflightSovereignMicrosoft,
} from "../../src/application/services/connections/connect-preflight.js";

function makeServiceAccountKey() {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    type: "service_account",
    client_email: "sa@proj.iam.gserviceaccount.com",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    token_uri: "https://oauth2.googleapis.com/token",
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function checkById(checks: Array<{ id: string }>, id: string) {
  return checks.find((c) => c.id === id) as any;
}

describe("preflightSovereignGoogle", () => {
  it("passes when each granted scope mints and its minimal read returns 2xx", async () => {
    const fetcher = vi.fn(async (url: any) => {
      const u = String(url);
      if (u.includes("oauth2.googleapis.com/token")) {
        return jsonResponse({ access_token: "ya29.mock", expires_in: 3600 });
      }
      if (u.includes("gmail.googleapis.com")) return jsonResponse({ messages: [{ id: "m1" }] });
      if (u.includes("calendar/v3")) return jsonResponse({ items: [{ id: "e1" }] });
      throw new Error(`unexpected url ${u}`);
    }) as unknown as typeof fetch;

    const res = await preflightSovereignGoogle({
      serviceAccountKey: makeServiceAccountKey(),
      subject: "alice@corp.com",
      fetcher,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.provider).toBe("GOOGLE");
    expect(res.data.subject).toBe("alice@corp.com");
    expect(res.data.ok).toBe(true);
    expect(res.data.checks.map((c) => c.id).sort()).toEqual(["calendar_read", "gmail_read"]);
    expect(res.data.checks.every((c) => c.status === "PASS")).toBe(true);
    // The Gmail read uses the minimal maxResults=1 message list.
    expect(fetcher).toHaveBeenCalledWith(
      expect.stringContaining("messages?maxResults=1"),
      expect.anything(),
    );
  });

  it("reports a 200 report with ok:false (not an error) when the DWD mint is rejected, with scope-specific remediation", async () => {
    const fetcher = vi.fn(async (url: any) => {
      const u = String(url);
      if (u.includes("oauth2.googleapis.com/token")) {
        return jsonResponse({ error: "unauthorized_client" }, 401);
      }
      throw new Error(`unexpected url ${u}`);
    }) as unknown as typeof fetch;

    const res = await preflightSovereignGoogle({
      serviceAccountKey: makeServiceAccountKey(),
      subject: "alice@corp.com",
      scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
      fetcher,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.ok).toBe(false);
    const gmail = checkById(res.data.checks, "gmail_read");
    expect(gmail.status).toBe("FAIL");
    expect(gmail.code).toBe("SOVEREIGN_GOOGLE_MINT_REJECTED");
    expect(gmail.remediation).toContain("domain-wide delegation");
  });

  it("distinguishes a successful mint but rejected read (403 -> scope not authorized)", async () => {
    const fetcher = vi.fn(async (url: any) => {
      const u = String(url);
      if (u.includes("oauth2.googleapis.com/token")) {
        return jsonResponse({ access_token: "ya29.mock", expires_in: 3600 });
      }
      if (u.includes("calendar/v3")) return jsonResponse({ error: "forbidden" }, 403);
      throw new Error(`unexpected url ${u}`);
    }) as unknown as typeof fetch;

    const res = await preflightSovereignGoogle({
      serviceAccountKey: makeServiceAccountKey(),
      subject: "alice@corp.com",
      scopes: ["https://www.googleapis.com/auth/calendar.readonly"],
      fetcher,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const cal = checkById(res.data.checks, "calendar_read");
    expect(cal.status).toBe("FAIL");
    expect(cal.code).toBe("SOVEREIGN_GOOGLE_READ_REJECTED");
    expect(cal.remediation).toContain("not authorized");
  });

  it("flags an unsignable private key as SOVEREIGN_GOOGLE_KEY_INVALID with a re-download remediation", async () => {
    const fetcher = vi.fn(async () => jsonResponse({})) as unknown as typeof fetch;
    const res = await preflightSovereignGoogle({
      serviceAccountKey: {
        type: "service_account",
        client_email: "sa@proj.iam.gserviceaccount.com",
        private_key: "-----BEGIN PRIVATE KEY-----\nnot-a-real-key\n-----END PRIVATE KEY-----",
      },
      subject: "alice@corp.com",
      scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
      fetcher,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const gmail = checkById(res.data.checks, "gmail_read");
    expect(gmail.status).toBe("FAIL");
    expect(gmail.code).toBe("SOVEREIGN_GOOGLE_KEY_INVALID");
    expect(gmail.remediation).toContain("Re-download");
  });

  it("rejects a malformed SA key as a 400 request error (nothing to probe)", async () => {
    const res = await preflightSovereignGoogle({
      serviceAccountKey: { not: "a key" },
      subject: "alice@corp.com",
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe("SOVEREIGN_GOOGLE_KEY_MALFORMED");
    expect(res.error.statusHint).toBe(400);
  });

  it("rejects a missing subject as a 400 request error", async () => {
    const res = await preflightSovereignGoogle({
      serviceAccountKey: makeServiceAccountKey(),
      subject: "  ",
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe("SOVEREIGN_GOOGLE_SUBJECT_REQUIRED");
  });
});

describe("preflightSovereignMicrosoft", () => {
  it("passes when the token mints and both the mailbox and calendar reads return 2xx", async () => {
    const fetcher = vi.fn(async (url: any) => {
      const u = String(url);
      if (u.includes("login.microsoftonline.com")) {
        return jsonResponse({ access_token: "eyJ.mock", expires_in: 3600 });
      }
      if (u.includes("/messages")) return jsonResponse({ value: [{ id: "m1" }] });
      if (u.includes("/events")) return jsonResponse({ value: [{ id: "e1" }] });
      throw new Error(`unexpected url ${u}`);
    }) as unknown as typeof fetch;

    const res = await preflightSovereignMicrosoft({
      tenantId: "tid",
      clientId: "cid",
      clientSecret: "secret",
      userId: "bob@corp.com",
      fetcher,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.provider).toBe("MICROSOFT_365");
    expect(res.data.ok).toBe(true);
    expect(res.data.checks.map((c) => c.id)).toEqual(["token_mint", "mail_read", "calendar_read"]);
    expect(res.data.checks.every((c) => c.status === "PASS")).toBe(true);
  });

  it("marks the reads SKIPPED when the app-only mint is rejected", async () => {
    const fetcher = vi.fn(async (url: any) => {
      const u = String(url);
      if (u.includes("login.microsoftonline.com")) {
        return jsonResponse({ error: "invalid_client" }, 401);
      }
      throw new Error(`unexpected url ${u}`);
    }) as unknown as typeof fetch;

    const res = await preflightSovereignMicrosoft({
      tenantId: "tid",
      clientId: "cid",
      clientSecret: "secret",
      userId: "bob@corp.com",
      fetcher,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.ok).toBe(false);
    expect(checkById(res.data.checks, "token_mint").status).toBe("FAIL");
    expect(checkById(res.data.checks, "mail_read").status).toBe("SKIPPED");
    expect(checkById(res.data.checks, "calendar_read").status).toBe("SKIPPED");
  });

  it("maps a 403 mailbox read to the missing Mail.Read application permission", async () => {
    const fetcher = vi.fn(async (url: any) => {
      const u = String(url);
      if (u.includes("login.microsoftonline.com")) {
        return jsonResponse({ access_token: "eyJ.mock", expires_in: 3600 });
      }
      if (u.includes("/messages")) return jsonResponse({ error: "Authorization_RequestDenied" }, 403);
      if (u.includes("/events")) return jsonResponse({ value: [{ id: "e1" }] });
      throw new Error(`unexpected url ${u}`);
    }) as unknown as typeof fetch;

    const res = await preflightSovereignMicrosoft({
      tenantId: "tid",
      clientId: "cid",
      clientSecret: "secret",
      userId: "bob@corp.com",
      fetcher,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const mail = checkById(res.data.checks, "mail_read");
    expect(mail.status).toBe("FAIL");
    expect(mail.code).toBe("SOVEREIGN_MS_READ_REJECTED");
    expect(mail.remediation).toContain("Mail.Read");
    // Calendar still passed, so the report isolates the one missing permission.
    expect(checkById(res.data.checks, "calendar_read").status).toBe("PASS");
  });

  it("maps a 404 read to a user-not-found / unlicensed remediation", async () => {
    const fetcher = vi.fn(async (url: any) => {
      const u = String(url);
      if (u.includes("login.microsoftonline.com")) {
        return jsonResponse({ access_token: "eyJ.mock", expires_in: 3600 });
      }
      return jsonResponse({ error: "ResourceNotFound" }, 404);
    }) as unknown as typeof fetch;

    const res = await preflightSovereignMicrosoft({
      tenantId: "tid",
      clientId: "cid",
      clientSecret: "secret",
      userId: "ghost@corp.com",
      fetcher,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(checkById(res.data.checks, "mail_read").remediation).toContain("not found");
  });

  it("rejects missing tenant fields as a 400 request error", async () => {
    const res = await preflightSovereignMicrosoft({
      tenantId: "",
      clientId: "cid",
      clientSecret: "secret",
      userId: "bob@corp.com",
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe("SOVEREIGN_MS_CONFIG_REQUIRED");
    expect(res.error.statusHint).toBe(400);
  });
});
