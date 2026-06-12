// FirebaseIdentityProvider: the cloud auth path. This is the existing verifyToUid Firebase branch
// from middleware/auth.ts, moved VERBATIM behind the IdentityProvider seam (the only change is the
// result shape: { uid } / { error } becomes { ok:true, subject } / { ok:false, error }). Behavior
// is byte-identical to today so the cloud Firebase path stays unchanged.
//
// The credential is EITHER a Bearer id token OR the `__session` cookie:
//   - Bearer header: always an id token -> verifyIdToken.
//   - `__session` cookie: in the emulator path the session route stores the raw id token
//     (the emulator cannot createSessionCookie), so verifyIdToken; in production the route
//     stores a real session cookie, so verifySessionCookie(cookie, true) with revocation check.
// The emulator branch is the SAME branch the session route uses (FIREBASE_AUTH_EMULATOR_HOST),
// keeping the set and the read coherent (ts-0 / sec-3 / cor-1).

import { getFirebaseAuth } from "../lib/firebase-admin.js";
import type { CredentialSource, IdentityProvider, VerifyResult } from "./identity-provider.js";

export class FirebaseIdentityProvider implements IdentityProvider {
  readonly mode = "firebase" as const;

  async verify(credential: string, source: CredentialSource): Promise<VerifyResult> {
    try {
      const auth = getFirebaseAuth();
      const usingEmulator = Boolean(process.env["FIREBASE_AUTH_EMULATOR_HOST"]);
      if (source === "cookie" && !usingEmulator) {
        const decoded = await auth.verifySessionCookie(credential, true);
        return { ok: true, subject: decoded.uid };
      }
      const decoded = await auth.verifyIdToken(credential);
      return { ok: true, subject: decoded.uid };
    } catch (cause) {
      // Swallow the reason out of the RESPONSE (never leak why a token was rejected), but RETURN it
      // so the hook can log it server-side. This is the line that distinguishes a wrong-project /
      // expired token from a misconfigured firebase-admin (the init throw lands here too).
      return { ok: false, error: cause instanceof Error ? cause.message : String(cause) };
    }
  }
}
