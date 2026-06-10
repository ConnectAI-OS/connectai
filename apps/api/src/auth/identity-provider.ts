// The provider-agnostic auth seam. A provider verifies an inbound credential to a stable
// subject string (written to User.authSubjectId) and, where it issues sessions, mints the
// __session cookie value. Downstream code keys only on `subject`.
export type AuthMode = "firebase" | "local" | "oidc";
export type CredentialSource = "bearer" | "cookie";
export type VerifyOk = { ok: true; subject: string };
export type VerifyErr = { ok: false; error: string };
export type VerifyResult = VerifyOk | VerifyErr;

export interface IdentityProvider {
  readonly mode: AuthMode;
  /** Verify a Bearer token or __session cookie to a stable subject, or return an error message (never thrown to the client). */
  verify(credential: string, source: CredentialSource): Promise<VerifyResult>;
}
