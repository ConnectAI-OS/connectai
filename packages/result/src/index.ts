// @connectai/result: the canonical structured-outcome type shared across
// connectai apps and packages. AppResult is the application-layer outcome
// type; AppError its failure shape. Extracted from the (previously
// duplicated) apps/api/src/application/result.ts and
// packages/inference/src/result.ts so there is one definition.
//
// Shape canonicalized on the apps/api form, including the optional
// statusHint (a transport-layer HTTP status hint) and details (an
// arbitrary structured payload for the failure).

export interface AppError {
  code: string;
  message: string;
  statusHint?: number;
  details?: unknown;
}

export type AppResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: AppError };

export function ok<T>(data: T): AppResult<T> {
  return { ok: true, data };
}

export function err<T = never>(error: AppError): AppResult<T> {
  return { ok: false, error };
}
