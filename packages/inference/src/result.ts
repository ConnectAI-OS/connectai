// AppResult / AppError for the inference chokepoint. Re-exported from the
// shared @connectai/result package so there is a single canonical definition
// (this used to carry its own copy alongside apps/api/src/application/
// result.ts). Kept as a thin re-export so existing
// `from "./result.js"` import paths in this package stay stable.

export * from "@connectai/result";
