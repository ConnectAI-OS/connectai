// S7 (TASK-20, REQ-O3 / REQ-S2; AC-1): the operator-only setup inference endpoints the first-run
// wizard's inference step consumes.
//
//   GET  /setup/inference/models       (authRequired:true): the configured inference mode + the
//     REQUIRED model status. For Ollama (mode "local") it reports the chat + embed models with
//     per-model present/missing/pulling state (+ progressPct), and `ready` (all present). For byo /
//     hosted it reports mode only (no pull): byo carries a best-effort endpoint reachability, hosted
//     reports the mode with NO outbound ping (the S3 guard: the ConnectAI gateway is never reached).
//
//   POST /setup/inference/models/pull  (authRequired:true): trigger `ollama pull` for a MISSING
//     required model (mode "local" only). Proxies Ollama POST /api/pull and tracks NDJSON progress
//     in the in-memory pull registry; GET then reflects "pulling" + progressPct. Idempotent (one
//     pull per model; no-op if already present/pulling). Ollama unreachable -> a named 502, not a 500.
//
// Both are authRequired:true: only an authenticated operator (the console, after the bootstrap
// auto-login) reads model state or starts a pull. Mode is resolved via the CANONICAL
// resolveInferenceMode() (the same strict resolver dispatch + component-health use), so the reported
// mode never diverges from what the brain actually does. The hosted path NEVER pings the gateway.
//
// No em dashes (CLAUDE.md).

import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { resolveInferenceMode } from "@connectai/inference/deployment.js";
import { ERROR_CODE, ERROR_MESSAGE, STATUS } from "../constants.js";
import {
  probeRequiredModels,
  startModelPull,
  isRequiredModel,
  requiredModelNames,
  OllamaUnreachableError,
  type RequiredModel,
} from "../application/services/setup/ollama-models.js";
import { getPull } from "../application/services/setup/ollama-pull-registry.js";

const BYO_INFERENCE_BASE_URL_ENV = "BYO_INFERENCE_BASE_URL";

const PullBodySchema = z.object({
  model: z.string().min(1).max(256),
});

/** Host (no path / no secret) of the configured BYO endpoint, for a display-only fact. */
function byoEndpointHost(): string | null {
  const raw = (process.env[BYO_INFERENCE_BASE_URL_ENV] ?? "").trim();
  if (!raw) return null;
  try {
    return new URL(raw).host;
  } catch {
    return null;
  }
}

export function registerSetupInferenceRoutes(app: FastifyInstance): void {
  app.route({
    method: "GET",
    url: "/setup/inference/models",
    config: { authRequired: true },
    handler: async (_request, reply) => {
      // CANONICAL strict resolver (throws on a bad COBRAIN_DEPLOYMENT_MODE: fail-closed). Wrapped so
      // a config error is a named 500-free verdict the wizard can render, not an opaque crash.
      let mode: "local" | "byo" | "hosted";
      try {
        mode = resolveInferenceMode();
      } catch (err) {
        const detail = err instanceof Error ? err.message : "inference mode misconfigured";
        return reply.code(STATUS.ok).send({
          ok: true,
          data: { mode: "hosted", reachable: false, detail, ready: false, pullable: false, models: [] },
        });
      }

      // byo: report mode + endpoint host (no secret) + best-effort reachability. No pull.
      if (mode === "byo") {
        const host = byoEndpointHost();
        return reply.code(STATUS.ok).send({
          ok: true,
          data: {
            mode,
            reachable: host !== null,
            detail: host
              ? `bring-your-own hosted endpoint configured (${host})`
              : `${BYO_INFERENCE_BASE_URL_ENV} is not configured`,
            ready: host !== null,
            pullable: false,
            models: [],
          },
        });
      }

      // hosted (ConnectAI gateway): report mode ONLY. Never ping the gateway (S3 guard). In self-host
      // mode this path is structurally forbidden anyway; the wizard surfaces the mode, no models.
      if (mode === "hosted") {
        return reply.code(STATUS.ok).send({
          ok: true,
          data: {
            mode,
            reachable: true,
            detail: "hosted (ConnectAI managed) inference; not applicable to self-host model pulls",
            ready: true,
            pullable: false,
            models: [],
          },
        });
      }

      // local (Ollama): the required-model status + pull progress.
      const probe = await probeRequiredModels();
      return reply.code(STATUS.ok).send({
        ok: true,
        data: {
          mode,
          reachable: probe.reachable,
          detail: probe.detail,
          ready: probe.ready,
          pullable: true,
          models: probe.models,
        },
      });
    },
  });

  app.route({
    method: "POST",
    url: "/setup/inference/models/pull",
    config: { authRequired: true },
    handler: async (request, reply) => {
      let mode: "local" | "byo" | "hosted";
      try {
        mode = resolveInferenceMode();
      } catch {
        return reply.code(STATUS.badRequest).send({
          ok: false,
          error: { code: ERROR_CODE.badRequest, message: "Inference mode is misconfigured." },
        });
      }

      // Pull is meaningful only for local Ollama. byo/hosted have no on-box model to fetch.
      if (mode !== "local") {
        return reply.code(STATUS.badRequest).send({
          ok: false,
          error: {
            code: ERROR_CODE.badRequest,
            message: `Model pull is only available for local Ollama inference (current mode: ${mode}).`,
          },
        });
      }

      const parsed = PullBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(STATUS.badRequest).send({
          ok: false,
          error: {
            code: ERROR_CODE.validationFailed,
            message: ERROR_MESSAGE.validationFailed,
            details: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
          },
        });
      }

      // Only the two REQUIRED models are pullable: this is the wizard's model-readiness step, not an
      // arbitrary `ollama pull` primitive.
      const { model } = parsed.data;
      if (!isRequiredModel(model)) {
        const { chat, embed } = requiredModelNames();
        return reply.code(STATUS.badRequest).send({
          ok: false,
          error: {
            code: ERROR_CODE.badRequest,
            message: `Only the required models may be pulled (${chat}, ${embed}).`,
          },
        });
      }

      // Idempotent: if already present (per a fresh probe) or already pulling, return the current
      // status without starting a second pull.
      const probe = await probeRequiredModels();
      const current = probe.models.find((m) => m.name === model);
      if (current && current.status === "present") {
        return reply.code(STATUS.ok).send({ ok: true, data: { model, status: "present" as const } });
      }
      if (current && current.status === "pulling") {
        return reply.code(STATUS.ok).send({
          ok: true,
          data: { model, status: "pulling" as const, progressPct: getPull(model)?.progressPct ?? 0 },
        });
      }

      try {
        const result = await startModelPull(model);
        return reply.code(STATUS.ok).send({ ok: true, data: { ...result } });
      } catch (err) {
        if (err instanceof OllamaUnreachableError) {
          request.log.warn({ err }, "setup: ollama pull could not start (unreachable)");
          return reply.code(STATUS.badRequest).send({
            ok: false,
            error: {
              code: "inference_unreachable",
              message: "Ollama is not reachable; cannot start the model download.",
            },
          });
        }
        throw err;
      }
    },
  });
}

/** Exported only so the OpenAPI registry's model item type stays in lockstep with the route. */
export type { RequiredModel };
