// Shared date/expiry formatting for token + agent rows. Lifted into @connectai/ui so
// the console Agents page and the web connect flow share ONE definition rather than
// drifting copies. No em dashes (CLAUDE.md).

/** A timestamp as a human local string, or "never" when absent/invalid. */
export function when(iso: string | null | undefined): string {
  if (!iso) return 'never';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'never' : d.toLocaleString();
}

/**
 * The expiry phrase for a token row: "no expiry" / "expired" / "expires <date>".
 * A revoked token shows "revoked" instead (handled at the call site).
 */
export function expiryNote(expiresAt: string | null | undefined): string {
  if (!expiresAt) return 'no expiry';
  const t = new Date(expiresAt).getTime();
  if (Number.isNaN(t)) return 'no expiry';
  if (t <= Date.now()) return 'expired';
  return `expires ${when(expiresAt)}`;
}
