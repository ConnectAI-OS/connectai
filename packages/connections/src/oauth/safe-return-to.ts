// Shared `safeReturnTo` open-redirect guard used by the OAuth authorize + callback routes. A forged
// `returnTo` must never bounce the browser to an attacker-controlled origin after the round-trip.
// Lifted verbatim from the Stafr email/oauth/safe-return-to.ts; the only change is DEFAULT, which
// points at the ConnectAI post-connect landing path.
//
// Invariant: every returnTo MUST resolve to a same-origin path. The guards defend against:
//   - external redirects (`https://evil.com/...`): rejected by `!startsWith('/')`.
//   - protocol-relative URLs (`//evil.com/path`): rejected by `startsWith('//')`.
//   - backslash-prefixed URLs (`/\evil.com/path`): WHATWG URL parses `new URL('/\\evil.com/path',
//     'http://x/')` to `http://evil.com/path`. Reject any value containing `\` so a backslash never
//     reaches the browser's URL parser.
//   - control-character-prefixed URLs (`/\t//evil.com`, `/\n//evil.com`, `/\r//evil.com`): WHATWG
//     URL silently strips ASCII TAB/LF/CR before parsing, so `/\t//evil.com` resolves to
//     `http://evil.com` even though startsWith('//') and includes('\\') both miss. Reject any string
//     containing ANY ASCII control char (0x00-0x1F or 0x7F DEL) BEFORE the slash checks so the
//     parser-stripping behavior cannot evade the guard.
// Do NOT relax these without a unit test for each of the four vectors.

const DEFAULT = "/connections";

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\x00-\x1F\x7F]/;

export function safeReturnTo(value: string | null | undefined): string {
  if (!value) return DEFAULT;
  // Reject ANY control char before the slash checks; the WHATWG URL parser strips TAB/LF/CR
  // mid-string and would otherwise turn `/\t//evil.com/path` into a foreign-origin redirect.
  if (CONTROL_CHARS.test(value)) return DEFAULT;
  if (!value.startsWith("/") || value.startsWith("//")) return DEFAULT;
  if (value.includes("\\")) return DEFAULT;
  return value;
}
