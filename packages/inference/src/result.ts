// AppResult / AppError: the structured outcome type for the inference
// chokepoint. Ported from Stafr's `lib/result` (and matching the shape
// already used in apps/api/src/application/result.ts). cobrain has no
// shared cross-package Result type yet, so the chokepoint carries its
// own copy rather than depending on an apps/ module (a package may not
// import from apps). When a shared Result package lands, re-export from
// there instead of duplicating.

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
