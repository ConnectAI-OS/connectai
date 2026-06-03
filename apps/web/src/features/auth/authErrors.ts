/**
 * Shared Firebase auth error map.
 *
 * Firebase auth throws errors carrying a `code` (for example
 * "auth/email-already-in-use"). This translates the codes we expect into a
 * friendly, plain-language string for the sign-in / sign-up surfaces, so the UI
 * never shows a raw "Firebase: Error (auth/...)." message.
 *
 * Returns `null` for the popup-cancelled codes (the user dismissing the Google
 * popup is not an error worth showing), so callers can stay silent.
 *
 * No em dashes (CLAUDE.md).
 */

// Extract the `auth/...` code from an unknown thrown value (same approach the
// pages used inline before this map existed).
function authCode(err: unknown): string {
  return typeof err === "object" && err !== null && "code" in err
    ? String((err as { code: unknown }).code)
    : "";
}

const FRIENDLY: Record<string, string> = {
  "auth/email-already-in-use":
    "This email is already registered. Please sign in instead.",
  "auth/weak-password": "Password is too weak. Use at least 8 characters.",
  "auth/invalid-email": "That email address does not look valid.",
  "auth/invalid-credential": "Email or password is incorrect.",
  "auth/wrong-password": "Email or password is incorrect.",
  "auth/user-not-found": "Email or password is incorrect.",
  "auth/too-many-requests":
    "Too many attempts. Please wait a moment and try again.",
};

// The user dismissing or racing the Google popup is not worth surfacing.
const SILENT = new Set([
  "auth/popup-closed-by-user",
  "auth/cancelled-popup-request",
]);

/**
 * Map a thrown Firebase auth error to a friendly message.
 *
 *   - known code -> a plain-language string.
 *   - popup-cancelled code -> `null` (caller stays silent).
 *   - anything else -> a sensible default fallback.
 */
export function firebaseAuthMessage(err: unknown): string | null {
  const code = authCode(err);
  if (SILENT.has(code)) return null;
  if (code in FRIENDLY) return FRIENDLY[code];
  return "Something went wrong. Please try again.";
}
