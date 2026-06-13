// @connectai/license — self-host license / entitlement layer (CON-34).
//
// Public surface. The verify + state core (verify.ts, state.ts, paseto-v4.ts)
// is pure and I/O-free so the air-gap zero-phone-home guarantee is structural.
// Enforcement hooks in apps/api + apps/loop-svc and the SelfHostLicense table
// land in later PRs (CON-34 slicing PR2/PR3).

export * from "./types.js";
export * from "./paseto-v4.js";
export * from "./trust-bundle.js";
export * from "./verify.js";
export * from "./state.js";
export * from "./counters.js";
export * from "./gate.js";
export * from "./heartbeat.js";
