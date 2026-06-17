// S7 (TASK-20, REQ-O3 / REQ-S2; AC-1): the operator-only setup inference endpoints the first-run
// wizard's inference step consumes.
//
//   GET  /setup/inference/config       (authRequired:true): the operator-facing inference setup
//     choice (`local` starter Ollama or `byo` OpenAI-compatible endpoint) and the non-secret facts
//     the wizard edits.
//
//   POST /setup/inference/config       (authRequired:true): persist the operator-facing inference
//     config, materialize it into the live runtime env, and return the non-secret shape.
//
//   GET  /setup/inference/models       (authRequired:true): the configured inference mode + the
//     REQUIRED model status. For Ollama (mode "local") it reports the chat + embed models with
//     per-model present/missing/pulling state (+ progressPct), and `ready` (all present). For byo
//     it reports mode only (no pull): byo carries a best-effort endpoint fact, with no secret echo.
//
//   POST /setup/inference/models/pull  (authRequired:true): trigger `ollama pull` for a MISSING
//     required model (mode "local" only). Proxies Ollama POST /api/pull and tracks NDJSON progress
//     in the in-memory pull registry; GET then reflects "pulling" + progressPct. Idempotent (one
//     pull per model; no-op if already present/pulling). Ollama unreachable -> a named 502, not a 500.
//
// These are authRequired:true surfaces: only an authenticated operator (the console, after the
// bootstrap auto-login) may read or mutate setup inference state. The runtime remains endpoint-first
// internally (the query path still routes through the self-host BYO provider), but the wizard gets a
// distinct operator-facing local|byo abstraction layered on top of that runtime contract.
//
// No em dashes (CLAUDE.md).

import type { FastifyInstance } from "fastify";
import { z } from "zod";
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
import {
  localOllamaAdminBaseUrl,
  readSetupInferenceConfig,
  readSetupInferenceRuntimeConfig,
  saveSetupInferenceConfig,
} from "../application/services/setup/inference-config.js";

const ConfigBodySchema = z.object({
  provider: z.enum(["local", "byo"]),
  endpointUrl: z.string().trim().optional(),
  chatModel: z.string().trim().optional(),
  embedModel: z.string().trim().optional(),
  apiKey: z.string().optional(),
});
const PullBodySchema = z.object({
  model: z.string().min(1).max(256),
});

/** Host (no path / no secret) of the configured BYO endpoint, for a display-only fact. */
function endpointHost(raw: string): string | null {
  if (!raw.trim()) return null;
  try {
    return new URL(raw).host;
  } catch {
    return null;
  }
}

export function registerSetupInferenceRoutes(app: FastifyInstance): void {
  app.route({
    method: "GET",
    url: "/setup/inference/config",
    config: { authRequired: true },
    handler: async (_request, reply) => {
      const data = await readSetupInferenceConfig();
      return reply.code(STATUS.ok).send({ ok: true, data });
    },
  });

  app.route({
    method: "POST",
    url: "/setup/inference/config",
    config: { authRequired: true, allowLocalCookieMutation: true },
    handler: async (request, reply) => {
      const parsed = ConfigBodySchema.safeParse(request.body ?? {});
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
      try {
        const data = await saveSetupInferenceConfig(parsed.data);
        return reply.code(STATUS.ok).send({ ok: true, data });
      } catch (err) {
        const message = err instanceof Error ? err.message : "Could not save inference configuration.";
        return reply.code(STATUS.badRequest).send({
          ok: false,
          error: { code: ERROR_CODE.badRequest, message },
        });
      }
    },
  });

  app.route({
    method: "GET",
    url: "/setup/inference/models",
    config: { authRequired: true },
    handler: async (_request, reply) => {
      const config = await readSetupInferenceRuntimeConfig();

      if (config.provider === "byo") {
        const host = endpointHost(config.endpointUrl);
        return reply.code(STATUS.ok).send({
          ok: true,
          data: {
            mode: "byo",
            reachable: host !== null,
            detail: host
              ? `bring-your-own hosted endpoint configured (${host})`
              : "Bring-your-own hosted endpoint is not configured.",
            ready: host !== null,
            pullable: false,
            models: [],
          },
        });
      }

      const probe = await probeRequiredModels({
        baseUrl: localOllamaAdminBaseUrl(config.endpointUrl),
        modelNames: { chat: config.chatModel, embed: config.embedModel },
      });
      return reply.code(STATUS.ok).send({
        ok: true,
        data: {
          mode: "local",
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
    config: { authRequired: true, allowLocalCookieMutation: true },
    handler: async (request, reply) => {
      const config = await readSetupInferenceRuntimeConfig();
      if (config.provider !== "local") {
        return reply.code(STATUS.badRequest).send({
          ok: false,
          error: {
            code: ERROR_CODE.badRequest,
            message:
              "Model pull is only available for the starter local Ollama configuration.",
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
      if (!isRequiredModel(model, { chat: config.chatModel, embed: config.embedModel })) {
        const { chat, embed } = requiredModelNames({
          chat: config.chatModel,
          embed: config.embedModel,
        });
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
      const baseUrl = localOllamaAdminBaseUrl(config.endpointUrl);
      const probe = await probeRequiredModels({
        baseUrl,
        modelNames: { chat: config.chatModel, embed: config.embedModel },
      });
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
        const result = await startModelPull(model, { baseUrl });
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
