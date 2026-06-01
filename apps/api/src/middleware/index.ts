// Middleware barrel. F1 ships only the auth hook; ip/mfa/terms/entitlement middleware
// (present in the FairShareEstate reference) are out of scope.

export { createAuthHook, type RequestAuth } from "./auth.js";
