// Ported verbatim from FairShareEstate functions/src/transport/rest/result.ts.
// Maps an application-layer AppError into a transport ApiResponse error.
// Use in handlers: `if (!result.ok) return appErr(result.error);`

import type { ApiResponse } from "./types.js";
import type { AppError } from "../application/result.js";

export function appErr<T = never>(error: AppError): ApiResponse<T> {
  return {
    ok: false,
    error: {
      code: error.code,
      message: error.message,
      statusHint: error.statusHint,
      details: error.details,
    },
  };
}
