// GET /config: the unauthenticated runtime-config endpoint. The SPA fetches this on load to learn
// how THIS instance is configured, so the auth mode (and inference mode) are runtime facts, not
// build-time VITE_* baked into the bundle. The same self-host image then drives a Firebase-cloud
// build OR a local-credential self-host build with no rebuild: only the env differs.
//
// authRequired:false (the client cannot have a session yet when it reads this). The body carries
// ONLY non-sensitive instance facts. SECURITY: never put a secret here (no vault key, no Firebase
// service account, no DB URL). The three fields below are the entire contract:
//   - authMode:       resolveAuthMode() ("firebase" | "local" | "oidc"), so the SPA renders the
//                     right sign-in flow.
//   - publicBaseUrl:  PUBLIC_BASE_URL (the production-correct value) else WEB_ORIGIN (dev / fallback).
//   - inferenceMode:  "local" when COBRAIN_INFERENCE_PROVIDER=ollama (self-host on-box inference),
//                     "byo" when =byo (the operator's own OpenAI-compatible hosted endpoint,
//                     S3/TASK-23), else "hosted" (ConnectAI's managed provider). A display fact,
//                     never a provider secret. Backward compatible: local/hosted are unchanged,
//                     byo is additive.

import type { FastifyInstance } from "fastify";
import { resolveAuthMode } from "../auth/auth-mode.js";
import { STATUS } from "../constants.js";

export function registerConfigRoute(app: FastifyInstance): void {
  app.route({
    method: "GET",
    url: "/config",
    config: { authRequired: false },
    handler: async (_request, reply) => {
      const publicBaseUrl = process.env["PUBLIC_BASE_URL"] ?? process.env["WEB_ORIGIN"] ?? "";
      const inferenceProvider = process.env["COBRAIN_INFERENCE_PROVIDER"];
      const inferenceMode =
        inferenceProvider === "ollama"
          ? "local"
          : inferenceProvider === "byo"
            ? "byo"
            : "hosted";
      return reply.code(STATUS.ok).send({
        ok: true,
        data: {
          authMode: resolveAuthMode(),
          publicBaseUrl,
          inferenceMode,
        },
      });
    },
  });
}
