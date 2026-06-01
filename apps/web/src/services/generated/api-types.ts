/* eslint-disable */
// GENERATED STUB - overwritten by WP5 (npm run openapi:client). Do not hand-edit.
//
// This file is a placeholder that mirrors the component schemas in
// apps/api/openapi/openapi.json so apps/web typechecks and builds before the
// WP5 generator (scripts/openapi/generate-web-client.mjs) emits the real
// types. Regenerate with `npm run openapi`.

export type ApiError = {
  ok: false;
  error: { code: string; message: string; details?: unknown };
};

export type HealthStatus = {
  service: "cobrain-api";
  status: "ok";
};

export type Workspace = {
  id: string;
  name: string;
  createdAt: string;
};
