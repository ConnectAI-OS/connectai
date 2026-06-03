// AppResult / AppError: the application-layer outcome type and its failure
// shape. Re-exported from the shared @connectai/result package so there is a
// single canonical definition (this used to carry its own copy, duplicated
// in packages/inference/src/result.ts). Kept as a thin re-export so every
// existing apps/api import path (`application/result`) stays stable.
// Transport maps AppError -> ApiResponse error via transport/result.ts (appErr).

export * from "@connectai/result";
