// Ported verbatim from FairShareEstate functions/src/application/result.ts.
// AppResult is the application-layer outcome type; AppError its failure shape.
// Transport maps AppError -> ApiResponse error via transport/result.ts (appErr).

export interface AppError {
  code: string;
  message: string;
  statusHint?: number;
  details?: unknown;
}

export type AppResult<T> = { ok: true; data: T } | { ok: false; error: AppError };

export function ok<T>(data: T): AppResult<T> {
  return { ok: true, data };
}

export function err<T = never>(error: AppError): AppResult<T> {
  return { ok: false, error };
}
