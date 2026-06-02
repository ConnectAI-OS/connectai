// @cobrain/connections public surface. Framework-free Google OAuth + Gmail mechanics. No Fastify /
// Next imports (the only framework coupling is a type-only @fastify/cookie import in oauth/state.ts
// for the cookie-options shape).

export * from "./oauth/index.js";
export * from "./gmail/index.js";
