/* eslint-disable */
// GENERATED STUB - overwritten by WP5 (npm run openapi:client). Do not hand-edit.
//
// This file is a placeholder that mirrors the operations in
// apps/api/openapi/openapi.json (operationIds getHealth / getWorkspace) so
// apps/web typechecks and builds before the WP5 generator
// (scripts/openapi/generate-web-client.mjs) emits the real client. It imports
// `apiRequest` from `@/services/api` exactly as the generated output does, so
// the import graph already matches. Regenerate with `npm run openapi`.

import { apiRequest } from "@/services/api";
import type * as ApiTypes from "./api-types";

export type ApiCallOptions = {
  signal?: AbortSignal;
};

export async function getHealth(options: ApiCallOptions = {}): Promise<ApiTypes.HealthStatus> {
  return apiRequest<ApiTypes.HealthStatus>(`/health`, {
    method: "GET",
    authRequired: false,
    signal: options.signal,
  });
}

export async function getWorkspace(
  params: { id: string },
  options: ApiCallOptions = {},
): Promise<ApiTypes.Workspace> {
  return apiRequest<ApiTypes.Workspace>(`/workspaces/${params.id}`, {
    method: "GET",
    authRequired: false,
    signal: options.signal,
  });
}
