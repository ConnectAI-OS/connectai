// Shared date/expiry formatting for the connect sections (used by ConnectedAgents and
// AdvancedTokens). Lifted here so the two sibling cards share one definition rather than
// drifting copies. No em dashes (CLAUDE.md).

export function when(iso: string | null): string {
  if (!iso) return "never";
  return new Date(iso).toLocaleString();
}

// The expiry phrase for a token row: no expiry / expired / expires <date>. A revoked
// token shows "- revoked" instead (handled at the call site).
export function expiryNote(expiresAt: string | null): string {
  if (!expiresAt) return "no expiry";
  if (new Date(expiresAt).getTime() <= Date.now()) return "expired";
  return `expires ${when(expiresAt)}`;
}
