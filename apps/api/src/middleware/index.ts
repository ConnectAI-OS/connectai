// Middleware barrel. The auth hook (F1) plus the self-host license guard (CON-34
// PR3); the dormant ip/mfa/terms/entitlement middleware from the reference is out of scope.

export { createAuthHook, type RequestAuth } from "./auth.js";
export { createLicenseGuardHook, LICENSE_WRITES_BLOCKED_CODE } from "./license-guard.js";
