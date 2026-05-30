import type { ApiFailure, ApiSuccess } from "@cobrain/contracts";

export function ok<TData>(data: TData): ApiSuccess<TData> {
  return { ok: true, data };
}

export function fail(code: string, message: string, details?: unknown): ApiFailure {
  return {
    ok: false,
    error: {
      code,
      message,
      details
    }
  };
}

