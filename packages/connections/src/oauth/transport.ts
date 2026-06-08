// Send an outbound message through the Gmail API on behalf of a connected user. Lifted-adapted from
// the predecessor email/oauth/transport.ts. Adaptations:
//   - Microsoft Graph transport dropped.
//   - The boundary token `=_predecessor_` is renamed `=_cobrain_`.
//   - `normalizeEmailAddress` is inlined (the predecessor `@/lib/email/address` import is not lifted) as a
//     minimal RFC-ish validity check + angle-address extraction.
//
// Flow: refresh the access token from the stored refresh_token, build an RFC 822 message +
// base64url-encode it, POST to /messages/send with { raw, threadId? }, and on a 401 (token expired
// between fetch + send) refresh once + retry. AppResult<T> at the boundary so callers branch on
// `.ok`.
//
// SECURITY (header injection): stripCrLf runs BEFORE encodeHeader on every header-bound value. The
// safety MUST NOT depend on the encodeHeader regex shape: strip first, encode second. Do NOT remove
// stripCrLf without updating the header-injection unit test.

import { z } from "zod";
import { ok, err, type AppResult } from "@connectai/result";
import { getOAuthConfig, getOAuthEnv } from "./platforms.js";
import { refreshGoogleAccessToken } from "./refresh.js";

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

// Minimal email normalization: extract an angle-address if present, lowercase + trim, and validate
// against a conservative regex. Returns null for an invalid address (inlined from predecessor's
// normalizeEmailAddress so transport stays dependency-light).
function normalizeEmailAddress(input: string): string | null {
  const angleMatch = input.match(/<([^>]+)>/);
  const candidate = (angleMatch?.[1] ?? input).trim().toLowerCase();
  return EMAIL_RE.test(candidate) ? candidate : null;
}

export type GmailSendInput = {
  refreshToken: string;
  /** Sender display + address; used as the From header. */
  from: string;
  /** Recipient email address(es); comma-joined for multiple. */
  to: string;
  subject: string;
  /** Plain-text body. Required even when `html` is present (multipart/alt). */
  body: string;
  /** Optional HTML body: when present, the message is multipart/alternative. */
  html?: string;
  /** Optional thread id: when present, Gmail threads the reply. */
  threadId?: string;
  /** RFC 2822 Message-ID being replied to. Gmail uses this with threadId. */
  inReplyTo?: string;
  /** RFC 2822 References chain for Gmail reply threading. */
  references?: string;
};

export type GmailSendResult = {
  messageId: string;
  threadId: string;
};

const GmailSendResponseSchema = z
  .object({
    id: z.string().min(1),
    threadId: z.string().min(1),
    labelIds: z.array(z.string()).optional(),
  })
  .passthrough();

/**
 * Strip CR / LF bytes from a header value. Defense-in-depth against header injection: if a name,
 * subject, or recipient string survives validation with an embedded `\r\n`, an attacker could
 * inject arbitrary headers ("\r\nBcc: attacker@evil.com"). encodeHeader also rejects control chars,
 * but the safety MUST NOT depend on the regex shape: strip first, encode second.
 */
function stripCrLf(value: string): string {
  return value.replace(/[\r\n]/g, "");
}

/**
 * Encode a string per RFC 2047 if it contains non-ASCII characters, so a Subject like "Hi Jose"
 * does not render as garbage in the recipient's client. Base64-encoded UTF-8 with `=?UTF-8?B?...?=`.
 * Callers MUST pass values that have been run through stripCrLf first.
 */
function encodeHeader(value: string): string {
  // Fast path: pure ASCII (printable) headers do not need encoding.
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

/**
 * Build the RFC 822 wire body for a Gmail send. Returns a base64url string suitable for the `raw`
 * field on /gmail/v1/users/me/messages/send. Exported for unit tests; production callers use
 * sendGmailMessage.
 */
export function buildRfc822Message(
  input: Omit<GmailSendInput, "refreshToken" | "threadId">,
): string {
  // Strip CR/LF on every header-bound value BEFORE encoding: an embedded `\r\nBcc: ...` would
  // otherwise smuggle an extra header into the message.
  const safeFrom = stripCrLf(input.from);
  const safeTo = stripCrLf(input.to);
  const safeSubject = stripCrLf(input.subject);
  const headers: string[] = [
    `From: ${encodeHeader(safeFrom)}`,
    `To: ${encodeHeader(safeTo)}`,
    `Subject: ${encodeHeader(safeSubject)}`,
    "MIME-Version: 1.0",
  ];
  if (input.inReplyTo) headers.push(`In-Reply-To: ${stripCrLf(input.inReplyTo)}`);
  if (input.references) headers.push(`References: ${stripCrLf(input.references)}`);

  let body: string;
  if (input.html) {
    // multipart/alternative: text/plain first, then text/html so a client that prefers HTML
    // (most do) renders the second part.
    const boundary = `=_cobrain_${Math.random().toString(36).slice(2, 12)}`;
    headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    const parts = [
      `--${boundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      // 8bit, not 7bit: the body is UTF-8 and may contain non-ASCII bytes. Declaring 7bit while
      // shipping non-ASCII bytes violates RFC 2045; Gmail accepts 8bit without re-encoding.
      "Content-Transfer-Encoding: 8bit",
      "",
      input.body,
      `--${boundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      "Content-Transfer-Encoding: 8bit",
      "",
      input.html,
      `--${boundary}--`,
      "",
    ];
    body = `${headers.join("\r\n")}\r\n\r\n${parts.join("\r\n")}`;
  } else {
    headers.push('Content-Type: text/plain; charset="UTF-8"');
    headers.push("Content-Transfer-Encoding: 8bit");
    body = `${headers.join("\r\n")}\r\n\r\n${input.body}`;
  }

  return Buffer.from(body, "utf8").toString("base64url");
}

/**
 * Send an email through Gmail on behalf of the connected user. Refreshes the access token first
 * (we do not trust any cached one: Google's tokens are short-lived), then POSTs the RFC 822 message.
 * On a 401 in the send path we attempt one refresh + retry; persistent 401s surface as
 * EMAIL_AUTH_REJECTED so the operator knows the user revoked access.
 */
export async function sendGmailMessage({
  fetcher = fetch,
  ...input
}: GmailSendInput & { fetcher?: typeof fetch }): Promise<
  AppResult<GmailSendResult>
> {
  const normalizedTo = normalizeEmailAddress(input.to);
  if (!normalizedTo) {
    return err({
      code: "EMAIL_TO_INVALID",
      message: "Recipient email address is invalid.",
      statusHint: 422,
    });
  }
  const config = getOAuthConfig("gmail");
  if (!config) {
    return err({
      code: "CONFIG_MISSING",
      message: "Gmail provider config missing",
      statusHint: 500,
    });
  }
  const env = getOAuthEnv(config);

  // Step 1: refresh the access token. The caller resolves the refresh_token from the vault at call
  // time, so a single fresh access token per send is the right shape.
  const refreshResult = await refreshGoogleAccessToken({
    provider: "gmail",
    refreshToken: input.refreshToken,
    fetcher,
  });
  if (!refreshResult.ok) return refreshResult;
  let accessToken = refreshResult.data.accessToken;

  // Step 2: build the wire body once; we may POST it twice (after a 401 retry) but the contents do
  // not change.
  const raw = buildRfc822Message({
    from: input.from,
    to: normalizedTo,
    subject: input.subject,
    body: input.body,
    html: input.html,
    inReplyTo: input.inReplyTo,
    references: input.references,
  });

  const sendBody: Record<string, unknown> = { raw };
  if (input.threadId) sendBody["threadId"] = input.threadId;

  const doPost = async (token: string): Promise<Response> =>
    fetcher(env.sendUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(sendBody),
    });

  let response: Response;
  try {
    response = await doPost(accessToken);
  } catch (cause) {
    return err({
      code: "EMAIL_SEND_FAILED",
      message: cause instanceof Error ? cause.message : "send fetch failed",
      statusHint: 502,
    });
  }

  // Step 3: on 401, refresh once more + retry. This catches the rare race where the access token
  // expires between the refresh above and the send call.
  if (response.status === 401) {
    const second = await refreshGoogleAccessToken({
      provider: "gmail",
      refreshToken: input.refreshToken,
      fetcher,
    });
    if (!second.ok) return second;
    accessToken = second.data.accessToken;
    try {
      response = await doPost(accessToken);
    } catch (cause) {
      return err({
        code: "EMAIL_SEND_FAILED",
        message: cause instanceof Error ? cause.message : "send retry fetch failed",
        statusHint: 502,
      });
    }
    if (response.status === 401) {
      return err({
        code: "EMAIL_AUTH_REJECTED",
        message:
          "Gmail rejected the access token after refresh retry; user may have revoked access",
        statusHint: 502,
      });
    }
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    return err({
      code: "EMAIL_SEND_FAILED",
      message: `Gmail send endpoint returned ${response.status}: ${text.slice(0, 500)}`,
      statusHint: 502,
    });
  }

  let parsed: z.infer<typeof GmailSendResponseSchema>;
  try {
    parsed = GmailSendResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({
      code: "EMAIL_SEND_RESPONSE_MALFORMED",
      message: cause instanceof Error ? cause.message : "malformed send response",
      statusHint: 502,
    });
  }

  return ok({
    messageId: parsed.id,
    threadId: parsed.threadId,
  });
}
