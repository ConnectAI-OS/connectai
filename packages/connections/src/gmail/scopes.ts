// Gmail OAuth scope helpers. Lifted verbatim from the predecessor communication/providers/gmail/
// scopes.ts. GMAIL_OMNICHANNEL_SCOPES are the scopes the Gmail connector needs for live thread
// fetch, mark-read, and reply send; `openid email` keeps mailbox labeling on the OIDC id_token.

export const GMAIL_OMNICHANNEL_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.send",
] as const;

const IMPLIED_GMAIL_SCOPES: Record<string, readonly string[]> = {
  "https://mail.google.com/": [
    "https://www.googleapis.com/auth/gmail.modify",
    "https://www.googleapis.com/auth/gmail.send",
  ],
};

export function normalizeOAuthScopes(scopes: string | readonly string[]): string[] {
  const values = typeof scopes === "string" ? scopes.split(/\s+/) : [...scopes];
  return [...new Set(values.map((scope) => scope.trim()).filter(Boolean))].sort();
}

export function hasRequiredGmailOmnichannelScopes(
  scopes: string | readonly string[],
): boolean {
  const normalized = new Set(normalizeOAuthScopes(scopes));
  for (const [scope, implied] of Object.entries(IMPLIED_GMAIL_SCOPES)) {
    if (normalized.has(scope)) {
      for (const impliedScope of implied) normalized.add(impliedScope);
    }
  }
  return GMAIL_OMNICHANNEL_SCOPES.every((scope) => normalized.has(scope));
}
