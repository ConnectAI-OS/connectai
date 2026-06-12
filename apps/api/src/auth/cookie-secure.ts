// Whether the __session cookie's `Secure` attribute should be set. A `Secure` cookie is only sent
// over https, so setting it on a plain-http self-host instance silently drops the session (cor-3 /
// test-1). The decision is therefore driven by the deployment's actual scheme, not by the Firebase
// emulator flag alone.
//
// Resolution order:
//   1. COOKIE_SECURE env override ("true"/"false"), for an operator who terminates TLS upstream and
//      knows the effective scheme better than the app does.
//   2. The scheme of PUBLIC_BASE_URL: https -> Secure, http -> not Secure. This is the
//      production-correct value the rest of the app already trusts for origin derivation.
//   3. Fallback (no PUBLIC_BASE_URL, e.g. the firebase/dev path): emulator-aware, Secure unless the
//      Firebase auth emulator is set (so app.inject's http cookie jar can read it in tests/dev).
//
// session.ts (firebase) and local-login.ts (local) BOTH call this so the set and the read agree.

export function cookieSecure(): boolean {
  const override = process.env["COOKIE_SECURE"]?.trim().toLowerCase();
  if (override === "true") return true;
  if (override === "false") return false;

  const publicBaseUrl = process.env["PUBLIC_BASE_URL"]?.trim();
  if (publicBaseUrl) {
    try {
      return new URL(publicBaseUrl).protocol === "https:";
    } catch {
      /* malformed PUBLIC_BASE_URL -> fall through to the emulator-aware default */
    }
  }

  // Firebase/dev fallback: Secure unless the emulator is running (emulator -> plain http localhost).
  return !process.env["FIREBASE_AUTH_EMULATOR_HOST"];
}
