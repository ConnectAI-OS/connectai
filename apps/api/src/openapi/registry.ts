// OpenAPI registry + the single source of zod schemas for every route.
// Ported from FairShareEstate functions/src/openapi/spec.ts (registry setup, okEnvelope,
// registerPath). The route zod schemas are authored ONCE here and imported by BOTH the
// routes (transport validation + handler typing) and the registerPath calls (spec emit),
// so there is no drift between what the API validates and what the spec advertises.

import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
  extendZodWithOpenApi,
} from '@asteasolutions/zod-to-openapi';
import * as zod from 'zod';
import { DISCONNECT_PROVIDER_KEYS } from '../application/services/connections/disconnect-providers.js';
import type { RouteSchema } from '../transport/types.js';

extendZodWithOpenApi(zod);
const { z } = zod;

export const registry = new OpenAPIRegistry();

// -- Security scheme --------------------------------------------------------
// The authed routes accept a Firebase id token as a Bearer credential (and, for the one OAuth
// navigation, the httpOnly __session cookie). Declaring the scheme + attaching `security` to the
// authRequired:true routes lets the generated web client emit an ACCURATE per-operation
// `authRequired` flag: the generator reads op.security (an array -> true, absent -> false). The
// server's onRequest auth hook remains the SOLE enforcement point; this is spec accuracy, not a new
// gate.
registry.registerComponent('securitySchemes', 'bearerAuth', {
  type: 'http',
  scheme: 'bearer',
  bearerFormat: 'Firebase id token',
});

// Reusable `security` requirement for authRequired:true operations.
const bearerSecurity = [{ bearerAuth: [] }];

// -- okEnvelope helper ------------------------------------------------------
// Mirrors FairShareEstate spec.ts: wraps the success 200/201 body so `data` is a
// named sub-schema and the wire envelope { ok:true, data } is described faithfully.
export function okEnvelope<T extends zod.ZodTypeAny>(schema: T) {
  return z.object({
    ok: z.literal(true),
    data: schema,
  });
}

// -- Shared error schema ----------------------------------------------------
export const ApiErrorSchema = registry.register(
  'ApiError',
  z.object({
    ok: z.literal(false),
    error: z.object({
      code: z.string(),
      message: z.string(),
      details: z.unknown().optional(),
    }),
  }),
);

const apiError = {
  content: {
    'application/json': {
      schema: ApiErrorSchema,
    },
  },
} as const;

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

export const HealthDataSchema = registry.register(
  'HealthStatus',
  z.object({
    service: z.literal('cobrain-api'),
    status: z.literal('ok'),
  }),
);

// RouteSchema consumed by routes/health.ts (transport validation + handler typing).
export const GetHealthSchema = {
  response: HealthDataSchema,
} satisfies RouteSchema;
export type GetHealthSchema = typeof GetHealthSchema;

registry.registerPath({
  method: 'get',
  path: '/health',
  operationId: 'getHealth',
  tags: ['meta'],
  summary: 'Liveness/readiness probe',
  responses: {
    200: {
      description: 'Service is healthy',
      content: {
        'application/json': {
          schema: okEnvelope(HealthDataSchema),
        },
      },
    },
  },
});

// ---------------------------------------------------------------------------
// Component health (S4 / TASK-4, REQ-U2 / REQ-S2 / REQ-W3, AC-4): the OPERATOR-ONLY
// readiness aggregator the self-host console dashboard consumes. DISTINCT from the
// liveness /health stub above: this reports a discrete, named state per core dependency
// (database, migrations, vault, inference, connectors) plus an overall worst-of verdict.
// authRequired:true; the connectors check is scoped to the authed operator's workspace.
// Each check is cheap, timeout-bounded, and fault-isolated (one failing component is
// reported `down` with a named cause; the endpoint still returns 200).
// ---------------------------------------------------------------------------

const ComponentStatusEnum = z.enum(['ok', 'degraded', 'down']);

export const ComponentHealthItemSchema = z.object({
  component: z.enum(['database', 'migrations', 'vault', 'inference', 'connectors']),
  status: ComponentStatusEnum,
  // A plain-language named cause / state. Always present (an "ok ..." string when healthy),
  // never a stack trace (REQ-W3).
  detail: z.string(),
  // Best-effort per-check timing.
  latencyMs: z.number().optional(),
});

export const ComponentsHealthDataSchema = registry.register(
  'ComponentsHealth',
  z.object({
    // The overall verdict = the worst component (down > degraded > ok).
    status: ComponentStatusEnum,
    checkedAt: z.string(),
    components: z.array(ComponentHealthItemSchema),
  }),
);

export const GetComponentHealthSchema = {
  response: ComponentsHealthDataSchema,
} satisfies RouteSchema;
export type GetComponentHealthSchema = typeof GetComponentHealthSchema;

registry.registerPath({
  method: 'get',
  path: '/health/components',
  operationId: 'getComponentHealth',
  tags: ['meta'],
  summary: 'Operator component-level readiness (database, migrations, vault, inference, connectors)',
  security: bearerSecurity,
  responses: {
    200: {
      description:
        'The component health report (overall + per-component named state). Always 200: a failing component is reported down, never a 500.',
      content: {
        'application/json': {
          schema: okEnvelope(ComponentsHealthDataSchema),
        },
      },
    },
    401: {
      description: 'Unauthorized',
      ...apiError,
    },
  },
});

// ---------------------------------------------------------------------------
// Workspace (the one sample resource)
// ---------------------------------------------------------------------------

// Workspace ids are opaque tokens (cuid / prefixed-cuid like `wsp_seed_default`):
// non-empty, no whitespace. A blank/whitespace id is a malformed request, not a
// "not found" lookup, so it must surface as a 400 validation_failed.
//
// SINGLE SOURCE: this one schema drives BOTH transport validation (GetWorkspaceSchema.params)
// AND the emitted spec's path param (registerPath request.params), via the .openapi() param
// metadata on the `id` field. There is deliberately no parallel inline param object.
export const WorkspaceParamsSchema = z.object({
  id: z
    .string()
    .min(1)
    .regex(/^\S+$/, 'id must not contain whitespace')
    .openapi({ param: { name: 'id', in: 'path' } }),
});

export const WorkspaceDataSchema = registry.register(
  'Workspace',
  z.object({
    id: z.string(),
    name: z.string(),
    createdAt: z.string(),
  }),
);

// RouteSchema consumed by routes/workspaces.ts.
export const GetWorkspaceSchema = {
  params: WorkspaceParamsSchema,
  response: WorkspaceDataSchema,
} satisfies RouteSchema;
export type GetWorkspaceSchema = typeof GetWorkspaceSchema;

registry.registerPath({
  method: 'get',
  path: '/workspaces/{id}',
  operationId: 'getWorkspace',
  tags: ['workspaces'],
  summary: 'Get a workspace by id',
  security: bearerSecurity,
  request: {
    params: WorkspaceParamsSchema,
  },
  responses: {
    200: {
      description: 'Workspace details',
      content: {
        'application/json': {
          schema: okEnvelope(WorkspaceDataSchema),
        },
      },
    },
    404: {
      description: 'Workspace not found',
      ...apiError,
    },
  },
});

// ---------------------------------------------------------------------------
// Auth (session establishment / teardown). These routes are authRequired:false: they are how
// a client exchanges a Firebase id token for a __session cookie, and how it clears it. They
// never read workspaceId from input (SR-1); the cookie carries only the verified token.
// ---------------------------------------------------------------------------

export const SessionBodySchema = z.object({
  idToken: z.string().min(1),
});

export const AuthOkDataSchema = registry.register(
  'AuthOk',
  z.object({
    ok: z.literal(true),
  }),
);

export const PostSessionSchema = {
  body: SessionBodySchema,
  response: AuthOkDataSchema,
} satisfies RouteSchema;
export type PostSessionSchema = typeof PostSessionSchema;

export const PostSignoutSchema = {
  response: AuthOkDataSchema,
} satisfies RouteSchema;
export type PostSignoutSchema = typeof PostSignoutSchema;

// Signup provisions a Workspace + OWNER User from a verified Firebase id token. workspaceName
// is optional (the handler derives a name from the email local-part, then a default fallback).
export const SignupBodySchema = z.object({
  idToken: z.string().min(1),
  workspaceName: z.string().trim().max(120).optional(),
});

export const PostSignupSchema = {
  body: SignupBodySchema,
  response: AuthOkDataSchema,
} satisfies RouteSchema;
export type PostSignupSchema = typeof PostSignupSchema;

registry.registerPath({
  method: 'post',
  path: '/auth/session',
  operationId: 'createSession',
  tags: ['auth'],
  summary: 'Exchange a Firebase id token for a session cookie',
  request: {
    body: {
      content: {
        'application/json': { schema: SessionBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: 'Session established',
      content: {
        'application/json': {
          schema: okEnvelope(AuthOkDataSchema),
        },
      },
    },
    401: {
      description: 'Invalid token',
      ...apiError,
    },
    404: {
      description: 'Firebase session exchange is disabled (the instance is not in AUTH_MODE=firebase)',
      ...apiError,
    },
  },
});

registry.registerPath({
  method: 'post',
  path: '/auth/signup',
  operationId: 'createSignup',
  tags: ['auth'],
  summary: 'Provision a Workspace + OWNER User for a verified Firebase identity',
  request: {
    body: {
      content: {
        'application/json': { schema: SignupBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: 'Workspace + user provisioned (idempotent)',
      content: {
        'application/json': {
          schema: okEnvelope(AuthOkDataSchema),
        },
      },
    },
    401: {
      description: 'Invalid token',
      ...apiError,
    },
    404: {
      description: 'Firebase signup is disabled (the instance is not in AUTH_MODE=firebase)',
      ...apiError,
    },
    409: {
      description: 'Email already registered to a different identity',
      ...apiError,
    },
  },
});

registry.registerPath({
  method: 'post',
  path: '/auth/signout',
  operationId: 'signout',
  tags: ['auth'],
  summary: 'Clear the session cookie',
  responses: {
    200: {
      description: 'Session cleared',
      content: {
        'application/json': {
          schema: okEnvelope(AuthOkDataSchema),
        },
      },
    },
  },
});

// S1 self-host: POST /auth/local/login is the AUTH_MODE=local password login. It exchanges an
// email+password (argon2id verified against LocalCredential) for the signed __session cookie. It is
// always mounted but returns 404 outside local mode (a cloud instance has no password endpoint).
// authRequired:false; it never reads workspaceId from input (the cookie carries the verified
// subject). A generic 401 covers both wrong-password and unknown-email (no factor leak); a 429 is
// the per-email throttle.
export const LocalLoginBodySchema = z.object({
  email: z.string().min(1),
  password: z.string().min(1),
});

export const PostLocalLoginSchema = {
  body: LocalLoginBodySchema,
  response: AuthOkDataSchema,
} satisfies RouteSchema;
export type PostLocalLoginSchema = typeof PostLocalLoginSchema;

registry.registerPath({
  method: 'post',
  path: '/auth/local/login',
  operationId: 'localLogin',
  tags: ['auth'],
  summary: 'Self-host password login: exchange email+password for a session cookie (AUTH_MODE=local)',
  request: {
    body: {
      content: {
        'application/json': { schema: LocalLoginBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: 'Session established (the __session cookie is set)',
      content: {
        'application/json': {
          schema: okEnvelope(AuthOkDataSchema),
        },
      },
    },
    400: {
      description: 'Missing or invalid email/password',
      ...apiError,
    },
    401: {
      description: 'Invalid credentials (wrong password or unknown email; generic, no factor leak)',
      ...apiError,
    },
    404: {
      description: 'Local login is disabled (the instance is not in AUTH_MODE=local)',
      ...apiError,
    },
    429: {
      description: 'Too many failed attempts for this email (throttled)',
      ...apiError,
    },
  },
});

// S9 self-host (TASK-21): POST /auth/local/password is the AUTH_MODE=local admin PASSWORD CHANGE,
// the day-2 "config is not write-once" runtime proof. An authenticated operator supplies the current
// password + a new password; on success the LocalCredential hash is rewritten so the next login uses
// the new password with no rebuild. It is always mounted but returns 404 outside local mode. The
// operator must be logged in (the handler resolves the session itself via the same cookie-only CSRF
// gate). Two DISTINCT failure shapes (S9 review): a generic 401 ONLY for an unauthenticated request,
// and a 403 current_password_incorrect for an AUTHENTICATED caller whose current password is wrong
// (so the console does NOT treat it as a session failure / redirect / retry). A 429 is the per-user
// current-password throttle. currentPassword max 1024 (argon2 DoS bound); newPassword min 8 (mirrors
// the bootstrap floor), max 1024. security: bearer (the generated client emits authRequired:true so
// it attaches the session credential).
export const LocalPasswordBodySchema = z.object({
  currentPassword: z.string().min(1).max(1024),
  newPassword: z.string().min(8).max(1024),
});

export const PostLocalPasswordSchema = {
  body: LocalPasswordBodySchema,
  response: AuthOkDataSchema,
} satisfies RouteSchema;
export type PostLocalPasswordSchema = typeof PostLocalPasswordSchema;

registry.registerPath({
  method: 'post',
  path: '/auth/local/password',
  operationId: 'changeLocalPassword',
  tags: ['auth'],
  summary: 'Self-host admin password change: verify the current password, set a new one (AUTH_MODE=local)',
  security: bearerSecurity,
  request: {
    body: {
      content: {
        'application/json': { schema: LocalPasswordBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: 'The password was changed (the new password is in effect immediately)',
      content: {
        'application/json': {
          schema: okEnvelope(AuthOkDataSchema),
        },
      },
    },
    400: {
      description: 'Missing or invalid currentPassword/newPassword (e.g. the new password is too short)',
      ...apiError,
    },
    401: {
      description: 'Not authenticated (no valid session); the only 401 this route emits',
      ...apiError,
    },
    403: {
      description:
        'Authenticated, but the current password is incorrect (code current_password_incorrect; distinct from 401 so the client does not redirect to login)',
      ...apiError,
    },
    404: {
      description: 'Password change is disabled (the instance is not in AUTH_MODE=local)',
      ...apiError,
    },
    429: {
      description: 'Too many failed current-password attempts for this operator (throttled)',
      ...apiError,
    },
  },
});

// ---------------------------------------------------------------------------
// Config (S1 self-host): GET /config is the unauthenticated runtime-config endpoint the SPA reads
// at load so the auth mode (and inference mode) are RUNTIME facts, not build-time VITE_*. The body
// carries ONLY non-sensitive instance facts (no secrets). authRequired:false.
// ---------------------------------------------------------------------------

export const ConfigDataSchema = registry.register(
  'RuntimeConfig',
  z.object({
    // How this instance authenticates, so the SPA renders the right sign-in flow.
    authMode: z.enum(['firebase', 'local', 'oidc']),
    // The production-correct public base URL (PUBLIC_BASE_URL) else WEB_ORIGIN.
    publicBaseUrl: z.string(),
    // The OPERATOR-FACING inference mode the console should render: "local" for
    // the starter local Ollama endpoint, "byo" for an operator-supplied
    // OpenAI-compatible endpoint, else "hosted" for ConnectAI's managed provider.
    // A display fact, never a secret.
    inferenceMode: z.enum(['local', 'byo', 'hosted']),
  }),
);

export const GetConfigSchema = {
  response: ConfigDataSchema,
} satisfies RouteSchema;
export type GetConfigSchema = typeof GetConfigSchema;

registry.registerPath({
  method: 'get',
  path: '/config',
  operationId: 'getConfig',
  tags: ['meta'],
  summary: 'Runtime instance config (auth mode, public base URL, inference mode); no secrets',
  responses: {
    200: {
      description: 'The runtime configuration the SPA reads at load',
      content: {
        'application/json': {
          schema: okEnvelope(ConfigDataSchema),
        },
      },
    },
  },
});

// ---------------------------------------------------------------------------
// Bootstrap (S2 self-host, AUTH_MODE=local): the hardened first-admin provisioning surface.
// POST /bootstrap/setup provisions the first operator, gated by the one-time setup token and a
// tamper-evident "operator exists" latch (410 once configured). GET /bootstrap/status reports
// whether the instance is configured so the wizard can decide whether to show setup. Both are
// authRequired:false and return 404 outside AUTH_MODE=local. NO secrets / token in any response.
// ---------------------------------------------------------------------------

// test-2: these bounds MIRROR the route's SetupBodySchema (routes/bootstrap.ts) exactly, so the
// published contract matches what the server actually rejects. The token/email/password max()s are
// the argon2 DoS-amplifier + sec-hygiene guards (an unbounded password would push ~1MB through
// argon2 per request); workspaceName is trim()ed there too. Keep in lockstep with that route schema.
export const BootstrapSetupBodySchema = z.object({
  // The one-time setup token (operator copies it from `docker logs`). Request-only; never echoed.
  token: z.string().min(1).max(512),
  email: z.string().min(1).max(320),
  password: z.string().min(8).max(1024),
  workspaceName: z.string().trim().max(120).optional(),
});

export const BootstrapSetupDataSchema = registry.register(
  'BootstrapSetup',
  z.object({
    ok: z.literal(true),
  }),
);

export const PostBootstrapSetupSchema = {
  body: BootstrapSetupBodySchema,
  response: BootstrapSetupDataSchema,
} satisfies RouteSchema;
export type PostBootstrapSetupSchema = typeof PostBootstrapSetupSchema;

export const BootstrapStatusDataSchema = registry.register(
  'BootstrapStatus',
  z.object({
    // True once an operator (any User) exists. The wizard shows setup only when false.
    configured: z.boolean(),
    authMode: z.enum(['firebase', 'local', 'oidc']),
  }),
);

export const GetBootstrapStatusSchema = {
  response: BootstrapStatusDataSchema,
} satisfies RouteSchema;
export type GetBootstrapStatusSchema = typeof GetBootstrapStatusSchema;

registry.registerPath({
  method: 'post',
  path: '/bootstrap/setup',
  operationId: 'bootstrapSetup',
  tags: ['bootstrap'],
  summary: 'Provision the first self-host admin (one-time, token-gated; 410 once configured)',
  request: {
    body: {
      content: {
        'application/json': { schema: BootstrapSetupBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: 'The first operator was provisioned (the setup token is consumed)',
      content: {
        'application/json': {
          schema: okEnvelope(BootstrapSetupDataSchema),
        },
      },
    },
    400: {
      description: 'Missing or invalid email/password/token',
      ...apiError,
    },
    401: {
      description: 'Invalid setup token (generic; no detail leak)',
      ...apiError,
    },
    404: {
      description: 'Bootstrap is disabled (the instance is not in AUTH_MODE=local)',
      ...apiError,
    },
    410: {
      description: 'The instance is already configured (an operator exists); the surface is closed',
      ...apiError,
    },
    429: {
      description: 'Too many setup-token attempts (throttled)',
      ...apiError,
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/bootstrap/status',
  operationId: 'bootstrapStatus',
  tags: ['bootstrap'],
  summary: 'Whether the self-host instance is configured (no secrets, no token)',
  responses: {
    200: {
      description: 'The configured flag + auth mode',
      content: {
        'application/json': {
          schema: okEnvelope(BootstrapStatusDataSchema),
        },
      },
    },
    404: {
      description: 'Bootstrap is disabled (the instance is not in AUTH_MODE=local)',
      ...apiError,
    },
  },
});

// ---------------------------------------------------------------------------
// Setup inference (CON-366 / CON-368): the operator-only endpoints the first-run wizard consumes.
// GET/POST /setup/inference/config exposes and persists the operator-facing `local` starter Ollama
// choice vs the `byo` OpenAI-compatible endpoint choice, without ever echoing the API key back.
// GET /setup/inference/models reports the configured mode and, for local Ollama, the required chat
// + embed model status (present/missing/pulling + progressPct) and `ready`. POST
// /setup/inference/models/pull triggers an `ollama pull` for a missing required model and tracks
// NDJSON progress in memory. authRequired:true throughout.
// ---------------------------------------------------------------------------

export const SetupInferenceConfigSchema = registry.register(
  'SetupInferenceConfig',
  z.object({
    provider: z.enum(['local', 'byo']),
    endpointUrl: z.string(),
    chatModel: z.string(),
    embedModel: z.string(),
    apiKeyConfigured: z.boolean(),
    isDefaultStarterEndpoint: z.boolean(),
  }),
);

export const SetupInferenceConfigBodySchema = z.object({
  provider: z.enum(['local', 'byo']),
  endpointUrl: z.string().optional(),
  chatModel: z.string().optional(),
  embedModel: z.string().optional(),
  apiKey: z.string().optional(),
});

export const GetSetupInferenceConfigSchema = {
  response: SetupInferenceConfigSchema,
} satisfies RouteSchema;
export type GetSetupInferenceConfigSchema = typeof GetSetupInferenceConfigSchema;

export const PostSetupInferenceConfigSchema = {
  body: SetupInferenceConfigBodySchema,
  response: SetupInferenceConfigSchema,
} satisfies RouteSchema;
export type PostSetupInferenceConfigSchema = typeof PostSetupInferenceConfigSchema;

export const SetupInferenceModelItemSchema = z.object({
  name: z.string(),
  role: z.enum(['chat', 'embed']),
  status: z.enum(['present', 'missing', 'pulling']),
  // Present only while status === "pulling": 0..100, best-effort from the Ollama NDJSON stream.
  progressPct: z.number().optional(),
});

export const SetupInferenceModelsDataSchema = registry.register(
  'SetupInferenceModels',
  z.object({
    // The operator-facing configured inference mode.
    mode: z.enum(['local', 'byo']),
    // Best-effort reachability of the configured provider (Ollama /api/tags for local; endpoint
    // fact only for byo).
    reachable: z.boolean(),
    // A plain-language note / named cause (never a stack trace).
    detail: z.string().optional(),
    // True when every required model is present (the wizard gates "ready to query" on this).
    ready: z.boolean(),
    // True only for local Ollama: the wizard may offer a Download (pull) per missing model.
    pullable: z.boolean(),
    // The required models (chat + embed) for local Ollama; empty for byo.
    models: z.array(SetupInferenceModelItemSchema),
  }),
);

export const GetSetupInferenceModelsSchema = {
  response: SetupInferenceModelsDataSchema,
} satisfies RouteSchema;
export type GetSetupInferenceModelsSchema = typeof GetSetupInferenceModelsSchema;

export const SetupInferencePullBodySchema = z.object({
  // The required model name to pull (must be one of the two required models; an arbitrary pull is
  // rejected 400). Bounded length (sec hygiene).
  model: z.string().min(1).max(256),
});

export const SetupInferencePullDataSchema = registry.register(
  'SetupInferencePull',
  z.object({
    model: z.string(),
    status: z.enum(['present', 'missing', 'pulling']),
    progressPct: z.number().optional(),
  }),
);

export const PostSetupInferencePullSchema = {
  body: SetupInferencePullBodySchema,
  response: SetupInferencePullDataSchema,
} satisfies RouteSchema;
export type PostSetupInferencePullSchema = typeof PostSetupInferencePullSchema;

registry.registerPath({
  method: 'get',
  path: '/setup/inference/config',
  operationId: 'getSetupInferenceConfig',
  tags: ['setup'],
  summary: 'Read the operator-facing self-host inference config (operator-only)',
  security: bearerSecurity,
  responses: {
    200: {
      description: 'Current inference setup facts with no secret leakage',
      content: {
        'application/json': { schema: okEnvelope(SetupInferenceConfigSchema) },
      },
    },
    401: { description: 'Unauthorized', ...apiError },
  },
});

registry.registerPath({
  method: 'post',
  path: '/setup/inference/config',
  operationId: 'saveSetupInferenceConfig',
  tags: ['setup'],
  summary: 'Persist the operator-facing self-host inference config (operator-only)',
  security: bearerSecurity,
  request: {
    body: {
      content: {
        'application/json': { schema: SetupInferenceConfigBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: 'Inference config saved; response never includes the API key',
      content: {
        'application/json': { schema: okEnvelope(SetupInferenceConfigSchema) },
      },
    },
    400: { description: 'Invalid provider, URL, or model input', ...apiError },
    401: { description: 'Unauthorized', ...apiError },
  },
});

registry.registerPath({
  method: 'get',
  path: '/setup/inference/models',
  operationId: 'getSetupInferenceModels',
  tags: ['setup'],
  summary: 'The configured inference mode + required Ollama model status (operator-only)',
  security: bearerSecurity,
  responses: {
    200: {
      description:
        'The inference mode and, for local Ollama, the required chat + embed model status. Always 200: an unreachable Ollama is reported reachable:false, never a 500.',
      content: {
        'application/json': { schema: okEnvelope(SetupInferenceModelsDataSchema) },
      },
    },
    401: { description: 'Unauthorized', ...apiError },
  },
});

registry.registerPath({
  method: 'post',
  path: '/setup/inference/models/pull',
  operationId: 'pullSetupInferenceModel',
  tags: ['setup'],
  summary: 'Trigger an `ollama pull` for a missing required model (local Ollama only)',
  security: bearerSecurity,
  request: {
    body: {
      content: {
        'application/json': { schema: SetupInferencePullBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: 'The pull was started (or the model was already present/pulling); poll GET for progress',
      content: {
        'application/json': { schema: okEnvelope(SetupInferencePullDataSchema) },
      },
    },
    400: {
      description: 'Not local mode, an unknown model, or Ollama is unreachable (inference_unreachable)',
      ...apiError,
    },
    401: { description: 'Unauthorized', ...apiError },
  },
});

// ---------------------------------------------------------------------------
// Proposals (F7): the approval-gate decision endpoint. POST /proposals/:id/decision
// drives the F5 act path exactly once on APPROVE/EDIT and writes a hash-chained
// ActionLedgerEntry; REJECT is terminal with no execution. authRequired:true;
// workspaceId + userId are session-bound (SR-1), never read from the body.
// ---------------------------------------------------------------------------

export const ProposalParamsSchema = z.object({
  id: z
    .string()
    .min(1)
    .regex(/^\S+$/, 'id must not contain whitespace')
    .openapi({ param: { name: 'id', in: 'path' } }),
});

export const ProposalDecisionBodySchema = z
  .object({
    decision: z.enum(['APPROVE', 'EDIT', 'REJECT']),
    // The edited action payload, required only when decision === 'EDIT'. The
    // service substitutes it for draftPayload on the act path.
    editedPayload: z.unknown().optional(),
  })
  // fs-1: EDIT implies a non-empty editedPayload. Without this, an EDIT with no
  // editedPayload would act on null (the service would substitute null for the
  // draft). Reject at the transport boundary (400) so a malformed EDIT never
  // reaches the act path. "Non-empty" = present, non-null, and (for an object)
  // having at least one key.
  .refine(
    (b) =>
      b.decision !== 'EDIT' ||
      (b.editedPayload !== undefined &&
        b.editedPayload !== null &&
        !(
          typeof b.editedPayload === 'object' && Object.keys(b.editedPayload as object).length === 0
        )),
    {
      message: 'EDIT requires a non-empty editedPayload',
      path: ['editedPayload'],
    },
  );

export const ProposalDecisionDataSchema = registry.register(
  'ProposalDecision',
  z.object({
    proposedActionId: z.string(),
    state: z.enum(['PENDING', 'APPROVED', 'EDITED', 'REJECTED', 'EXECUTED']),
    ledgerEntryId: z.string().nullable(),
    noop: z.boolean(),
  }),
);

export const PostProposalDecisionSchema = {
  params: ProposalParamsSchema,
  body: ProposalDecisionBodySchema,
  response: ProposalDecisionDataSchema,
} satisfies RouteSchema;
export type PostProposalDecisionSchema = typeof PostProposalDecisionSchema;

registry.registerPath({
  method: 'post',
  path: '/proposals/{id}/decision',
  operationId: 'decideProposal',
  tags: ['proposals'],
  summary: 'Approve, edit, or reject a proposed action',
  security: bearerSecurity,
  request: {
    params: ProposalParamsSchema,
    body: {
      content: {
        'application/json': { schema: ProposalDecisionBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: 'Decision recorded (and act executed on approve/edit)',
      content: {
        'application/json': {
          schema: okEnvelope(ProposalDecisionDataSchema),
        },
      },
    },
    403: {
      description: 'Proposal rejected / cross-tenant denied',
      ...apiError,
    },
    404: {
      description: 'No such proposal in this workspace',
      ...apiError,
    },
  },
});

// ---------------------------------------------------------------------------
// Query (stage/queryable-demo): the authed natural-language Q&A endpoint. POST
// /query answers a question grounded ONLY in the workspace company brain
// (approved BrainFacts) via the inference chokepoint, with citations.
// authRequired:true; workspaceId is session-bound (SR-1), NEVER from the body.
// ---------------------------------------------------------------------------

export const QueryBodySchema = z.object({
  question: z.string().min(1),
  // S4: an optional per-provider drill-down scope. When set (the web "search deeper in X" affordance),
  // the semantic_search source scope is PINNED to these providers so the answer deepens a single provider.
  sourceTypes: z.array(z.string()).optional(),
});

// M2 contract change (documented): the routed answer shape supersedes the
// gmail-live `{ answer, citations, factsConsidered }`. The request body stays
// `{ question }`. The response now carries:
//   - `freshness`: the per-source last-sync stamp + the as_of clock + a label
//     ("as of last sync ..." or "as of last sync (pending)" when M3's sync
//     stamps are not yet written);
//   - `coverage`: the synthesized coverage window (earliestCovered + backfilling);
//   - `declined`: a discriminator so a ground-or-decline is a TYPED outcome (not
//     an empty answer); when true, `reason` carries the decline texture.
// `factsConsidered` is RETAINED conceptually by `citations.length` (the count of
// load-bearing citations); the dedicated field is dropped from the contract.
export const FreshnessStampSchema = z.object({
  label: z.string(),
  pending: z.boolean(),
  asOfClock: z.string(),
  perSource: z.array(
    z.object({
      provider: z.string(),
      status: z.string(),
      lastSyncedAt: z.string().nullable(),
      actionRequired: z.boolean(),
      // M6 (REQ-S2 / W3, additive): the staleness verdict + the reconnect prompt the
      // M5 UI renders. `stale` is true when the source is ACTION_REQUIRED (answered
      // from last-synced data, never presented as current); `reconnectPrompt` is the
      // no-PII string surfaced verbatim when stale.
      stale: z.boolean(),
      reconnectPrompt: z.string().optional(),
    }),
  ),
});

export const CoverageStampSchema = z.object({
  earliestCovered: z.string().nullable(),
  backfilling: z.boolean(),
});

export const QueryDataSchema = registry.register(
  'QueryAnswer',
  z.object({
    answer: z.string(),
    citations: z.array(
      z.object({
        statement: z.string(),
        breadcrumb: z.unknown(),
      }),
    ),
    freshness: FreshnessStampSchema,
    coverage: CoverageStampSchema,
    declined: z.boolean(),
    // Present only on a decline; names the decline texture. Must stay in lockstep with the
    // router's RoutedDecline["reason"] union (includes 'capability-gap', emitted when a question
    // targets a kind/attribute no connected source can answer; 'not-indexed-yet', emitted when a
    // derived-table read is still waiting on async enrichment; and 'service-unavailable', emitted when
    // the inference layer is temporarily down, e.g. the overload/credit circuit is open).
    reason: z
      .enum(['no-grounding', 'coverage-limit', 'stale', 'ambiguous', 'capability-gap', 'not-indexed-yet', 'service-unavailable'])
      .optional(),
    // S4: present only on a CLARIFY (the loop asked one bounded question instead of guessing). `answer`
    // carries the question; `options` are display-only chips. The PRODUCER emits exactly one variant
    // (answer / decline / clarify), so `clarifying` and `reason` are never both present; the schema keeps
    // both optional rather than refining, since the router is the single source of that disjointness.
    clarifying: z.boolean().optional(),
    options: z.array(z.object({ label: z.string(), ref: z.string() })).optional(),
    // S3 (D1): present ONLY on a best-effort-with-caveat answer (declined === false). A fixed sentence
    // the renderer shows as an accessible caveat banner. Never present on a decline or a clarify.
    caveat: z.string().optional(),
    // S4: per-provider drill-down options on a THIN terminal state (a caveated best-effort answer, or a
    // no-grounding decline while sources ARE connected). The UI offers "search deeper in <displayName>",
    // which re-queries with `sourceTypes: [provider]`. Absent on confident answers + the connected==0 /
    // capability-gap declines.
    drillDown: z
      .array(z.object({ provider: z.string(), displayName: z.string() }))
      .optional(),
  }),
);

export const PostQuerySchema = {
  body: QueryBodySchema,
  response: QueryDataSchema,
} satisfies RouteSchema;
export type PostQuerySchema = typeof PostQuerySchema;

registry.registerPath({
  method: 'post',
  path: '/query',
  operationId: 'answerQuestion',
  tags: ['query'],
  summary: 'Answer a natural-language question grounded in the company brain',
  security: bearerSecurity,
  request: {
    body: {
      content: {
        'application/json': { schema: QueryBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: 'A grounded answer with citations',
      content: {
        'application/json': {
          schema: okEnvelope(QueryDataSchema),
        },
      },
    },
    401: {
      description: 'Unauthorized',
      ...apiError,
    },
    500: {
      description: 'Retrieval or inference failure',
      ...apiError,
    },
  },
});

// ---------------------------------------------------------------------------
// Chats: persisted workspace-scoped Brain chat transcripts. Answer generation
// still routes through the existing query router; these routes add persistence.
// ---------------------------------------------------------------------------

export const ChatParamsSchema = z.object({
  id: z
    .string()
    .min(1)
    .regex(/^\S+$/, "id must not contain whitespace")
    .openapi({ param: { name: "id", in: "path" } }),
});

export const ChatMessageDataSchema = registry.register(
  "ChatMessage",
  z.object({
    id: z.string(),
    turnId: z.string().nullable(),
    turnOrdinal: z.number().int().nullable(),
    role: z.enum(["USER", "ASSISTANT"]),
    content: z.string(),
    answerSnapshot: QueryDataSchema.nullable(),
    createdAt: z.string(),
  }),
);

export const ChatTurnDataSchema = registry.register(
  "ChatTurn",
  z.object({
    id: z.string(),
    ordinal: z.number().int(),
    question: z.string(),
    answer: QueryDataSchema,
    userMessageId: z.string(),
    assistantMessageId: z.string(),
    createdAt: z.string(),
    answeredAt: z.string(),
  }),
);

export const ChatSummaryDataSchema = registry.register(
  "ChatSummary",
  z.object({
    id: z.string(),
    title: z.string(),
    preview: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
);

export const ChatDetailDataSchema = registry.register(
  "ChatDetail",
  ChatSummaryDataSchema.extend({
    messages: z.array(ChatMessageDataSchema),
    turns: z.array(ChatTurnDataSchema),
  }),
);

export const ChatsDataSchema = registry.register(
  "Chats",
  z.object({
    chats: z.array(ChatSummaryDataSchema),
  }),
);

export const DeleteChatDataSchema = registry.register(
  "DeleteChat",
  z.object({
    id: z.string(),
    deletedAt: z.string(),
  }),
);

export const GetChatsSchema = {
  response: ChatsDataSchema,
} satisfies RouteSchema;
export type GetChatsSchema = typeof GetChatsSchema;

export const PostChatSchema = {
  body: QueryBodySchema,
  response: ChatDetailDataSchema,
} satisfies RouteSchema;
export type PostChatSchema = typeof PostChatSchema;

export const GetChatSchema = {
  params: ChatParamsSchema,
  response: ChatDetailDataSchema,
} satisfies RouteSchema;
export type GetChatSchema = typeof GetChatSchema;

export const PostChatMessageSchema = {
  params: ChatParamsSchema,
  body: QueryBodySchema,
  response: ChatDetailDataSchema,
} satisfies RouteSchema;
export type PostChatMessageSchema = typeof PostChatMessageSchema;

export const DeleteChatSchema = {
  params: ChatParamsSchema,
  response: DeleteChatDataSchema,
} satisfies RouteSchema;
export type DeleteChatSchema = typeof DeleteChatSchema;

registry.registerPath({
  method: "get",
  path: "/chats",
  operationId: "listChats",
  tags: ["chats"],
  summary: "List persisted workspace chats",
  security: bearerSecurity,
  responses: {
    200: {
      description: "Persisted chats",
      content: {
        "application/json": {
          schema: okEnvelope(ChatsDataSchema),
        },
      },
    },
    401: {
      description: "Unauthorized",
      ...apiError,
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/chats",
  operationId: "createChat",
  tags: ["chats"],
  summary: "Create a chat from the first question",
  security: bearerSecurity,
  request: {
    body: {
      content: {
        "application/json": { schema: QueryBodySchema },
      },
    },
  },
  responses: {
    201: {
      description: "Created chat transcript",
      content: {
        "application/json": {
          schema: okEnvelope(ChatDetailDataSchema),
        },
      },
    },
    401: {
      description: "Unauthorized",
      ...apiError,
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/chats/{id}",
  operationId: "getChat",
  tags: ["chats"],
  summary: "Get a persisted chat transcript",
  security: bearerSecurity,
  request: {
    params: ChatParamsSchema,
  },
  responses: {
    200: {
      description: "Chat transcript",
      content: {
        "application/json": {
          schema: okEnvelope(ChatDetailDataSchema),
        },
      },
    },
    401: {
      description: "Unauthorized",
      ...apiError,
    },
    404: {
      description: "Chat not found",
      ...apiError,
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/chats/{id}/messages",
  operationId: "createChatMessage",
  tags: ["chats"],
  summary: "Append a question and answer to a chat",
  security: bearerSecurity,
  request: {
    params: ChatParamsSchema,
    body: {
      content: {
        "application/json": { schema: QueryBodySchema },
      },
    },
  },
  responses: {
    201: {
      description: "Updated chat transcript",
      content: {
        "application/json": {
          schema: okEnvelope(ChatDetailDataSchema),
        },
      },
    },
    401: {
      description: "Unauthorized",
      ...apiError,
    },
    404: {
      description: "Chat not found",
      ...apiError,
    },
  },
});

registry.registerPath({
  method: "delete",
  path: "/chats/{id}",
  operationId: "deleteChat",
  tags: ["chats"],
  summary: "Soft-delete a chat",
  security: bearerSecurity,
  request: {
    params: ChatParamsSchema,
  },
  responses: {
    200: {
      description: "Deleted chat id",
      content: {
        "application/json": {
          schema: okEnvelope(DeleteChatDataSchema),
        },
      },
    },
    401: {
      description: "Unauthorized",
      ...apiError,
    },
    404: {
      description: "Chat not found",
      ...apiError,
    },
  },
});

// ---------------------------------------------------------------------------
// Connections (M5a): the read-only connection-status surface. GET /connections
// lists the workspace's ProviderConnection rows so the UI can render which
// providers are connected (and at what status). authRequired:true; session-
// scoped (workspaceId resolved from the verified session, SR-1, never input).
//
// PRIVACY (BINDING, database.md section 2): the payload exposes the PROVIDER
// and the connection STATUS only. NO mailbox email address, NO display name.
// The accountLabel column in the DB embeds the mailbox (e.g. "Gmail - x@y.com"),
// so it is DELIBERATELY NOT returned here. M5a ships the minimal shape; M5b adds
// lastSyncedAt + freshness (still non-raw, non-PII).
// ---------------------------------------------------------------------------

export const ConnectionItemSchema = z.object({
  // The external provider enum. A non-PII identifier.
  provider: z.enum(["GMAIL", "GOOGLE_CALENDAR", "GRANOLA", "SLACK", "NOTION", "CALENDLY", "LINEAR", "GITHUB", "INTERCOM", "QUICKBOOKS_ONLINE", "JIRA", "ZOOM", "STRIPE", "ATTIO", "HUBSPOT", "DISCORD", "MICROSOFT_365", "PAPERCLIP"]),
  // The connection lifecycle status (NOT_CONNECTED | PENDING | READY |
  // ACTION_REQUIRED). Non-PII metadata only.
  status: z.enum(['NOT_CONNECTED', 'PENDING', 'READY', 'ACTION_REQUIRED']),
  // M5b: the brain-side Connection's last successful sync, ISO-8601, or null when
  // never synced (M3 pending). Non-PII metadata only. Resolved by joining the
  // OAuth-side ProviderConnection to the brain-side Connection on (workspace,
  // provider) so the UI can render "as of last sync ..." per source (REQ-S4).
  lastSyncedAt: z.string().nullable(),
  // M5b: a coarse freshness verdict the UI maps to a status-token pill:
  //   - "fresh": READY + a real lastSyncedAt + the synced data is searchable;
  //   - "pending": READY but no sync stamp yet (M3 sync not yet written);
  //   - "stale": the source needs owner attention (ACTION_REQUIRED) -> reconnect;
  //   - "degraded": READY + synced, but the ingested episodes are NOT retrievable yet
  //     (every embed failed, e.g. the inference gateway was out of credits). Connected and
  //     syncing, but not searchable; surfaced honestly instead of a misleading "fresh" (Fix 2).
  // Derived server-side from status + lastSyncedAt + retrievability; the UI never recomputes it.
  freshness: z.enum(['fresh', 'pending', 'stale', 'degraded']),
});

export const ConnectionsDataSchema = registry.register(
  'Connections',
  z.object({
    connections: z.array(ConnectionItemSchema),
  }),
);

export const GetConnectionsSchema = {
  response: ConnectionsDataSchema,
} satisfies RouteSchema;
export type GetConnectionsSchema = typeof GetConnectionsSchema;

registry.registerPath({
  method: 'get',
  path: '/connections',
  operationId: 'listConnections',
  tags: ['connections'],
  summary: "List the workspace's provider connections (provider + status only)",
  security: bearerSecurity,
  responses: {
    200: {
      description: "The provider connections for the session's workspace",
      content: {
        'application/json': {
          schema: okEnvelope(ConnectionsDataSchema),
        },
      },
    },
    401: {
      description: 'Unauthorized',
      ...apiError,
    },
  },
});

// ---------------------------------------------------------------------------
// Connect Granola (connector-platform activation): POST /connections/granola.
// Granola is a key-paste connector (no OAuth). The body carries the grn_ API key
// the user generated in the Granola desktop app; the handler validates it (live
// ping), writes it to the vault, and creates the READY connection + brain
// Connection so the generic sync loop ingests the workspace's meetings.
// authRequired:true; workspaceId is session-bound (SR-1), never from the body.
// The key is request-only (never echoed back, never logged).
// ---------------------------------------------------------------------------

export const ConnectGranolaBodySchema = z.object({
  // The grn_ API key. Request-only: never stored in the DB (vault only), never returned.
  apiKey: z.string().min(1),
});

export const ConnectGranolaDataSchema = registry.register(
  'ConnectGranola',
  z.object({
    provider: z.literal('GRANOLA'),
    status: z.literal('READY'),
    providerConnectionId: z.string(),
    brainConnectionId: z.string(),
  }),
);

export const PostConnectGranolaSchema = {
  body: ConnectGranolaBodySchema,
  response: ConnectGranolaDataSchema,
} satisfies RouteSchema;
export type PostConnectGranolaSchema = typeof PostConnectGranolaSchema;

registry.registerPath({
  method: 'post',
  path: '/connections/granola',
  operationId: 'connectGranola',
  tags: ['connections'],
  summary: 'Connect Granola with a pasted API key (validate, vault the key, create the connection)',
  security: bearerSecurity,
  request: {
    body: {
      content: {
        'application/json': { schema: ConnectGranolaBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: 'Granola connected (READY)',
      content: {
        'application/json': {
          schema: okEnvelope(ConnectGranolaDataSchema),
        },
      },
    },
    400: {
      description: 'Missing or invalid Granola API key',
      ...apiError,
    },
    401: {
      description: 'Unauthorized',
      ...apiError,
    },
  },
});

// ---------------------------------------------------------------------------
// Connect GitHub (connector-platform activation): POST /connections/github.
// GitHub uses a GitHub App installation. The body carries only the numeric
// installation id. The handler validates it by minting an installation token,
// writes only derived operational metadata to the vault, and creates the READY
// connection + brain Connection. authRequired:true; workspaceId is
// session-bound (SR-1), never from the body.
// ---------------------------------------------------------------------------

export const ConnectGitHubBodySchema = z.object({
  installationId: z.string().regex(/^\d+$/),
});

export const ConnectGitHubDataSchema = registry.register(
  "ConnectGitHub",
  z.object({
    provider: z.literal("GITHUB"),
    status: z.literal("READY"),
    providerConnectionId: z.string(),
    brainConnectionId: z.string(),
  }),
);

export const PostConnectGitHubSchema = {
  body: ConnectGitHubBodySchema,
  response: ConnectGitHubDataSchema,
} satisfies RouteSchema;
export type PostConnectGitHubSchema = typeof PostConnectGitHubSchema;

registry.registerPath({
  method: "post",
  path: "/connections/github",
  operationId: "connectGitHub",
  tags: ["connections"],
  summary: "Connect GitHub with a GitHub App installation id",
  security: bearerSecurity,
  request: {
    body: {
      content: {
        "application/json": { schema: ConnectGitHubBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: "GitHub connected (READY)",
      content: {
        "application/json": {
          schema: okEnvelope(ConnectGitHubDataSchema),
        },
      },
    },
    400: {
      description: "Missing or invalid GitHub installation id",
      ...apiError,
    },
    401: {
      description: "Unauthorized",
      ...apiError,
    },
    403: {
      description: "GitHub installation validation was forbidden",
      ...apiError,
    },
    404: {
      description: "GitHub installation was not found or is not accessible",
      ...apiError,
    },
    502: {
      description: "GitHub provider validation failed transiently",
      ...apiError,
    },
    500: {
      description: "GitHub platform App credentials are not configured",
      ...apiError,
    },
  },
});

// ---------------------------------------------------------------------------
// Connect Discord (connector-platform activation): POST /connections/discord.
// Discord USER OAuth cannot read channel message history over REST, so Discord is
// a bot-token API connector: the owner creates a Discord app + bot, enables the
// Message Content intent, invites the bot (Read Message History) to the server,
// and pastes the BOT TOKEN. The handler validates it with a live /users/@me ping,
// vaults the token (+ optional guild/channel allowlist), and creates the READY
// connection + brain Connection. authRequired:true; workspaceId is session-bound
// (SR-1), never from the body. The token is request-only and never echoed back.
// ---------------------------------------------------------------------------

export const ConnectDiscordBodySchema = z.object({
  // The Discord bot token. Request-only: never stored in the DB (vault only), never returned.
  botToken: z.string().min(1),
  // Optional allowlists captured at connect time. When channelIds is set the bot reads exactly those
  // channels; otherwise it enumerates the guilds it is in (optionally filtered to guildIds).
  guildIds: z.array(z.string()).optional(),
  channelIds: z.array(z.string()).optional(),
});

export const ConnectDiscordDataSchema = registry.register(
  "ConnectDiscord",
  z.object({
    provider: z.literal("DISCORD"),
    status: z.literal("READY"),
    providerConnectionId: z.string(),
    brainConnectionId: z.string(),
  }),
);

export const PostConnectDiscordSchema = {
  body: ConnectDiscordBodySchema,
  response: ConnectDiscordDataSchema,
} satisfies RouteSchema;
export type PostConnectDiscordSchema = typeof PostConnectDiscordSchema;

registry.registerPath({
  method: "post",
  path: "/connections/discord",
  operationId: "connectDiscord",
  tags: ["connections"],
  summary: "Connect Discord with a pasted bot token (validate, vault the token, create the connection)",
  security: bearerSecurity,
  request: {
    body: {
      content: {
        "application/json": { schema: ConnectDiscordBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: "Discord connected (READY)",
      content: {
        "application/json": {
          schema: okEnvelope(ConnectDiscordDataSchema),
        },
      },
    },
    400: {
      description: "Missing or invalid Discord bot token",
      ...apiError,
    },
    401: {
      description: "Unauthorized",
      ...apiError,
    },
  },
});

// ---------------------------------------------------------------------------
// Sovereign connect (CON-32, Option E): admin-provisioned TENANT credentials for
// Google Workspace + Microsoft 365, the providers Option D (token-paste) cannot
// reach. Zero per-user OAuth, zero ConnectAI-owned OAuth app: the credential lives
// entirely in the customer's own cloud tenant. Three endpoints, all authRequired
// and session-scoped (SR-1); the credential is request-only (vault only), never
// echoed back:
//   - POST /connections/sovereign/google     (SA key + DWD, per-mailbox accounts)
//   - POST /connections/sovereign/microsoft  (tenant app + admin consent, per-user)
//   - POST /connections/sovereign/microsoft/users  (enumerate selectable users)
// Each connect validates the credential LIVE (mint a token + one read) before any
// write. Console UX is the frontend sibling; this is the exposed API contract.
// ---------------------------------------------------------------------------

const SovereignConnectDataSchema = registry.register(
  "SovereignConnect",
  z.object({
    // ExternalProvider enum value(s) connected, comma-joined (Google = "GMAIL,GOOGLE_CALENDAR").
    provider: z.string(),
    status: z.literal("READY"),
    // One account per selected mailbox/user, summed across provisioned connectors.
    accountsCreated: z.number().int().nonnegative(),
    providerConnectionIds: z.array(z.string()),
    brainConnectionIds: z.array(z.string()),
  }),
);

export const ConnectSovereignGoogleBodySchema = z.object({
  // The service-account JSON key file the admin downloads from their GCP project and uploads, verbatim.
  // Request-only: stored in the vault under cred_<id>, never in the DB, never returned.
  serviceAccountKey: z.record(z.string(), z.unknown()),
  // The mailboxes to impersonate + ingest (the connect-flow selection). One account is created per entry.
  subjects: z.array(z.string().min(1)).min(1),
  // Optional DWD scopes; defaults to gmail.readonly + calendar.readonly (least-scope read).
  scopes: z.array(z.string().min(1)).optional(),
});

export const PostConnectSovereignGoogleSchema = {
  body: ConnectSovereignGoogleBodySchema,
  response: SovereignConnectDataSchema,
} satisfies RouteSchema;
export type PostConnectSovereignGoogleSchema = typeof PostConnectSovereignGoogleSchema;

export const ConnectSovereignMicrosoftBodySchema = z.object({
  tenantId: z.string().min(1),
  clientId: z.string().min(1),
  // The app client secret. Request-only: vaulted under cred_<id>, never in the DB, never returned.
  clientSecret: z.string().min(1),
  // The users to ingest (id or userPrincipalName). One account is created per entry.
  userIds: z.array(z.string().min(1)).min(1),
});

export const PostConnectSovereignMicrosoftSchema = {
  body: ConnectSovereignMicrosoftBodySchema,
  response: SovereignConnectDataSchema,
} satisfies RouteSchema;
export type PostConnectSovereignMicrosoftSchema = typeof PostConnectSovereignMicrosoftSchema;

export const SovereignMicrosoftUsersBodySchema = z.object({
  tenantId: z.string().min(1),
  clientId: z.string().min(1),
  clientSecret: z.string().min(1),
  limit: z.number().int().positive().max(999).optional(),
});

export const SovereignMicrosoftUsersDataSchema = registry.register(
  "SovereignMicrosoftUsers",
  z.object({
    users: z.array(
      z.object({
        id: z.string(),
        email: z.string(),
        displayName: z.string().optional(),
      }),
    ),
  }),
);

export const PostSovereignMicrosoftUsersSchema = {
  body: SovereignMicrosoftUsersBodySchema,
  response: SovereignMicrosoftUsersDataSchema,
} satisfies RouteSchema;
export type PostSovereignMicrosoftUsersSchema = typeof PostSovereignMicrosoftUsersSchema;

registry.registerPath({
  method: "post",
  path: "/connections/sovereign/google",
  operationId: "connectSovereignGoogle",
  tags: ["connections"],
  summary:
    "Connect Google Workspace via an uploaded service-account key + domain-wide delegation (validate live, vault the key, create one account per selected mailbox)",
  security: bearerSecurity,
  request: {
    body: { content: { "application/json": { schema: ConnectSovereignGoogleBodySchema } } },
  },
  responses: {
    200: {
      description: "Google Workspace connected (READY)",
      content: { "application/json": { schema: okEnvelope(SovereignConnectDataSchema) } },
    },
    400: { description: "Missing/invalid key, subjects, or scopes", ...apiError },
    401: { description: "Unauthorized", ...apiError },
    502: { description: "Token mint or read probe failed (check DWD grant)", ...apiError },
  },
});

registry.registerPath({
  method: "post",
  path: "/connections/sovereign/microsoft",
  operationId: "connectSovereignMicrosoft",
  tags: ["connections"],
  summary:
    "Connect Microsoft 365 via a tenant app registration + admin consent (validate live, vault the secret, create one account per selected user)",
  security: bearerSecurity,
  request: {
    body: { content: { "application/json": { schema: ConnectSovereignMicrosoftBodySchema } } },
  },
  responses: {
    200: {
      description: "Microsoft 365 connected (READY)",
      content: { "application/json": { schema: okEnvelope(SovereignConnectDataSchema) } },
    },
    400: { description: "Missing tenant fields or users", ...apiError },
    401: { description: "Unauthorized", ...apiError },
    502: { description: "Token mint or Graph read failed (check admin consent)", ...apiError },
  },
});

registry.registerPath({
  method: "post",
  path: "/connections/sovereign/microsoft/users",
  operationId: "listSovereignMicrosoftUsers",
  tags: ["connections"],
  summary:
    "Enumerate selectable Microsoft 365 tenant users for the connect flow (mint an app-only token, list /users)",
  security: bearerSecurity,
  request: {
    body: { content: { "application/json": { schema: SovereignMicrosoftUsersBodySchema } } },
  },
  responses: {
    200: {
      description: "Tenant users",
      content: { "application/json": { schema: okEnvelope(SovereignMicrosoftUsersDataSchema) } },
    },
    400: { description: "Missing tenant fields", ...apiError },
    401: { description: "Unauthorized", ...apiError },
    502: { description: "Token mint or Graph read failed", ...apiError },
  },
});

// ---------------------------------------------------------------------------
// Sovereign-connect PREFLIGHT / self-test (CON-73). After (or before) saving a
// sovereign credential, an admin runs a real token-mint + a real minimal read
// against the configured tenant and gets a per-capability pass/fail with an
// actionable, scope-specific remediation. A FAILED self-test is a 200 with a
// report whose `ok:false` carries the failures (a misconfiguration is a
// successful diagnostic, not a server fault); only a malformed request is a 400.
// authRequired + session-scoped; the credential is request-only, never echoed.
//   - POST /connections/sovereign/google/preflight     (per-mailbox, per-scope)
//   - POST /connections/sovereign/microsoft/preflight  (per-user, per-permission)
// ---------------------------------------------------------------------------

const SovereignPreflightCheckSchema = z.object({
  id: z.string(),
  label: z.string(),
  status: z.enum(["PASS", "FAIL", "SKIPPED"]),
  code: z.string().optional(),
  message: z.string(),
  remediation: z.string().optional(),
});

const SovereignPreflightDataSchema = registry.register(
  "SovereignPreflight",
  z.object({
    // "GOOGLE" or "MICROSOFT_365".
    provider: z.string(),
    // True only when every non-skipped check passed.
    ok: z.boolean(),
    // The mailbox/user the probe targeted (echoed from the request).
    subject: z.string(),
    checks: z.array(SovereignPreflightCheckSchema),
  }),
);

export const SovereignGooglePreflightBodySchema = z.object({
  // The service-account JSON key file, verbatim. Request-only: never persisted on this path, never echoed.
  serviceAccountKey: z.record(z.string(), z.unknown()),
  // The single mailbox to self-test (the impersonation subject).
  subject: z.string().min(1),
  // Optional DWD scopes; defaults to gmail.readonly + calendar.readonly (least-scope read).
  scopes: z.array(z.string().min(1)).optional(),
});

export const PostSovereignGooglePreflightSchema = {
  body: SovereignGooglePreflightBodySchema,
  response: SovereignPreflightDataSchema,
} satisfies RouteSchema;
export type PostSovereignGooglePreflightSchema = typeof PostSovereignGooglePreflightSchema;

export const SovereignMicrosoftPreflightBodySchema = z.object({
  tenantId: z.string().min(1),
  clientId: z.string().min(1),
  // The app client secret. Request-only: never persisted on this path, never echoed.
  clientSecret: z.string().min(1),
  // The single user (id or userPrincipalName) to self-test.
  userId: z.string().min(1),
});

export const PostSovereignMicrosoftPreflightSchema = {
  body: SovereignMicrosoftPreflightBodySchema,
  response: SovereignPreflightDataSchema,
} satisfies RouteSchema;
export type PostSovereignMicrosoftPreflightSchema = typeof PostSovereignMicrosoftPreflightSchema;

registry.registerPath({
  method: "post",
  path: "/connections/sovereign/google/preflight",
  operationId: "preflightSovereignGoogle",
  tags: ["connections"],
  summary:
    "Self-test a Google Workspace sovereign credential: mint an impersonated token + minimal Gmail/Calendar read per granted scope, report actionable pass/fail (no write)",
  security: bearerSecurity,
  request: {
    body: { content: { "application/json": { schema: SovereignGooglePreflightBodySchema } } },
  },
  responses: {
    200: {
      description: "Self-test report (check `ok` and per-check `status`)",
      content: { "application/json": { schema: okEnvelope(SovereignPreflightDataSchema) } },
    },
    400: { description: "Malformed key or missing subject", ...apiError },
    401: { description: "Unauthorized", ...apiError },
  },
});

registry.registerPath({
  method: "post",
  path: "/connections/sovereign/microsoft/preflight",
  operationId: "preflightSovereignMicrosoft",
  tags: ["connections"],
  summary:
    "Self-test a Microsoft 365 sovereign credential: mint an app-only token + minimal mailbox/calendar read for the target user, report actionable pass/fail (no write)",
  security: bearerSecurity,
  request: {
    body: { content: { "application/json": { schema: SovereignMicrosoftPreflightBodySchema } } },
  },
  responses: {
    200: {
      description: "Self-test report (check `ok` and per-check `status`)",
      content: { "application/json": { schema: okEnvelope(SovereignPreflightDataSchema) } },
    },
    400: { description: "Missing tenant fields or user", ...apiError },
    401: { description: "Unauthorized", ...apiError },
  },
});

// ---------------------------------------------------------------------------
// Connect with a BYO token (CON-31, Option D sovereign-default): POST
// /connections/token is the GENERALIZED paste-and-validate path for every
// provider that supports a durable long-lived token (Slack, Notion, Linear,
// Stripe, Intercom, Calendly). The body carries the provider key + the pasted
// token; the handler validates it LIVE via a transport ping, vaults it, and
// creates the READY connection + brain Connection. authRequired:true; the
// workspace is session-bound (SR-1). The token is request-only, never echoed.
// One endpoint, discriminated by `provider`, so the console has a single
// contract for the whole BYO-token provider set.
// ---------------------------------------------------------------------------

export const BYO_TOKEN_PROVIDER_KEYS = [
  "slack",
  "notion",
  "linear",
  "stripe",
  "intercom",
  "calendly",
  // CON-42: connector/sync-path changes (no-refresh, Basic-over-site, S2S minting) landed these three.
  "hubspot",
  "jira",
  "zoom",
  // CON-78: Paperclip durable read token (multi-field: token + baseUrl + companyId).
  "paperclip",
] as const;

export const ConnectWithTokenBodySchema = z.object({
  // The provider to connect. Must be one of the BYO-token-capable providers.
  provider: z.enum(BYO_TOKEN_PROVIDER_KEYS),
  // The pasted long-lived token for single-credential providers (PAT / API key / private-app token /
  // bot token). Request-only: never stored in the DB (vault only), never returned. Multi-field
  // providers (Jira: email/apiToken/siteUrl, Zoom: accountId/clientId/clientSecret) use `credentials`.
  token: z.string().min(1).optional(),
  // Multi-field credential map for providers whose auth needs more than one value. Each value is
  // request-only and vault-only at rest, exactly like `token`.
  credentials: z.record(z.string(), z.string()).optional(),
});

export const ConnectWithTokenDataSchema = registry.register(
  "ConnectWithToken",
  z.object({
    // The ExternalProvider enum value for the connected provider (e.g. "SLACK").
    provider: z.string(),
    status: z.literal("READY"),
    providerConnectionId: z.string(),
    brainConnectionId: z.string(),
  }),
);

export const PostConnectWithTokenSchema = {
  body: ConnectWithTokenBodySchema,
  response: ConnectWithTokenDataSchema,
} satisfies RouteSchema;
export type PostConnectWithTokenSchema = typeof PostConnectWithTokenSchema;

registry.registerPath({
  method: "post",
  path: "/connections/token",
  operationId: "connectWithToken",
  tags: ["connections"],
  summary:
    "Connect a token-capable provider with a pasted token (validate live, vault the token, create the connection)",
  security: bearerSecurity,
  request: {
    body: {
      content: {
        "application/json": { schema: ConnectWithTokenBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: "Provider connected (READY)",
      content: {
        "application/json": {
          schema: okEnvelope(ConnectWithTokenDataSchema),
        },
      },
    },
    400: {
      description: "Missing/invalid token, or unsupported provider",
      ...apiError,
    },
    401: {
      description: "Unauthorized",
      ...apiError,
    },
  },
});

// ---------------------------------------------------------------------------
// Disconnect (M8-3, UI/agent parity): DELETE /connections/:provider disconnects
// a source. It flips ProviderConnection + ProviderAccount to NOT_CONNECTED,
// DROPS the vault credential (mandatory, no orphaned token), best-effort revokes
// the Google token, and KEEPS the derived brain by default (a "remove and
// forget" purge is a separate future action). authRequired:true, session-scoped
// (a workspace cannot disconnect another's connection). The same capability is
// exposed as the disconnect_source tool-bus path (agent parity, PLAN.md sec 2).
//
// The :provider path segment is the ExternalProvider enum, the same identifier
// GET /connections returns.
// ---------------------------------------------------------------------------

export const DisconnectParamsSchema = z.object({
  provider: z
    .enum(DISCONNECT_PROVIDER_KEYS)
    .openapi({ param: { name: "provider", in: "path" } }),
});

export const DisconnectDataSchema = registry.register(
  'Disconnect',
  z.object({
    provider: z.enum(DISCONNECT_PROVIDER_KEYS),
    // Always NOT_CONNECTED on success (the lifecycle status after disconnect).
    status: z.literal('NOT_CONNECTED'),
    // True when a vault credential was dropped (false when there was none).
    credentialDropped: z.boolean(),
    // True when Google acknowledged the best-effort token revoke.
    tokenRevoked: z.boolean(),
    // True (default): the derived brain was kept (derived-only, breadcrumb-grounded).
    brainKept: z.boolean(),
  }),
);

export const DeleteConnectionSchema = {
  params: DisconnectParamsSchema,
  response: DisconnectDataSchema,
} satisfies RouteSchema;
export type DeleteConnectionSchema = typeof DeleteConnectionSchema;

registry.registerPath({
  method: 'delete',
  path: '/connections/{provider}',
  operationId: 'disconnectConnection',
  tags: ['connections'],
  summary: 'Disconnect a source (drop the credential, revoke the token, keep the derived brain)',
  security: bearerSecurity,
  request: { params: DisconnectParamsSchema },
  responses: {
    200: {
      description: 'The source was disconnected',
      content: {
        'application/json': {
          schema: okEnvelope(DisconnectDataSchema),
        },
      },
    },
    401: { description: 'Unauthorized', ...apiError },
    404: { description: 'No such connection in this workspace', ...apiError },
    // CREDENTIAL_DROP_INCOMPLETE: a vault secret drop (or the credential-row
    // delete / status flip) failed, so the connection was NOT disconnected and
    // the orphaned state is surfaced for retry rather than reported as success
    // (privacy-binding, database.md section 5: no silently-orphaned token).
    502: { description: 'The credential drop did not complete; retry', ...apiError },
  },
});

// ---------------------------------------------------------------------------
// Insights (M5b read surface over the M4 read-only Insight rows). GET /insights
// lists the workspace's proffered-insight cards; POST /insights/:id/dismiss is a
// UI dismissal state (REQ-U8: a UI flag, not brain learning); POST
// /insights/:id/draft is the FOUNDER-TRIGGERED draft-from-insight affordance (the
// resolved pending-proposal source, M5 doc "Risks / open questions"): it creates
// a PENDING draft_and_send_email ProposedAction paired to the insight so the feed
// has a real proposal to approve. All authRequired:true, session-scoped (SR-1).
//
// PRIVACY (BINDING, database.md): the payload is DERIVED text only (the
// observation + rationale are deterministic templates with no sender name /
// subject / body), the breadcrumb (the re-fetch handle), confidence, type, and
// non-content metadata. NO raw field crosses to the SPA.
// ---------------------------------------------------------------------------

export const InsightItemSchema = z.object({
  id: z.string(),
  insightType: z.string(),
  // DERIVED template text (no raw body / subject / name).
  observation: z.string(),
  rationale: z.string(),
  confidence: z.number(),
  // The re-fetch handle: { provider, externalId, permalink }. Allowed durable.
  breadcrumb: z.unknown(),
  relatedEntityId: z.string().nullable(),
  createdAt: z.string(),
  // Set when the founder dismissed the card (a UI state). Null = open.
  dismissedAt: z.string().nullable(),
  // True when this insight is ACTIONABLE (an unanswered_email): the feed shows a
  // "Draft a reply" control wired to POST /insights/:id/draft. Derived from
  // insightType server-side so the UI does not hardcode the type list.
  actionable: z.boolean(),
  // True when a PENDING ProposedAction is already paired to this insight (a draft
  // exists). The feed then renders the ProposalCard instead of offering "Draft".
  hasPendingProposal: z.boolean(),
});

export const InsightsDataSchema = registry.register(
  'Insights',
  z.object({
    insights: z.array(InsightItemSchema),
  }),
);

// GET /insights?status=open (default) | all. open = not dismissed.
export const InsightsQuerySchema = z.object({
  status: z
    .enum(['open', 'all'])
    .optional()
    .openapi({ param: { name: 'status', in: 'query' } }),
});

export const GetInsightsSchema = {
  querystring: InsightsQuerySchema,
  response: InsightsDataSchema,
} satisfies RouteSchema;
export type GetInsightsSchema = typeof GetInsightsSchema;

registry.registerPath({
  method: 'get',
  path: '/insights',
  operationId: 'listInsights',
  tags: ['insights'],
  summary: "List the workspace's proffered-insight cards (derived text only)",
  security: bearerSecurity,
  request: { query: InsightsQuerySchema },
  responses: {
    200: {
      description: "The proffered-insight cards for the session's workspace",
      content: {
        'application/json': { schema: okEnvelope(InsightsDataSchema) },
      },
    },
    401: { description: 'Unauthorized', ...apiError },
  },
});

export const InsightParamsSchema = z.object({
  id: z
    .string()
    .min(1)
    .regex(/^\S+$/, 'id must not contain whitespace')
    .openapi({ param: { name: 'id', in: 'path' } }),
});

export const InsightDismissDataSchema = registry.register(
  'InsightDismiss',
  z.object({
    id: z.string(),
    dismissedAt: z.string(),
  }),
);

export const PostInsightDismissSchema = {
  params: InsightParamsSchema,
  response: InsightDismissDataSchema,
} satisfies RouteSchema;
export type PostInsightDismissSchema = typeof PostInsightDismissSchema;

registry.registerPath({
  method: 'post',
  path: '/insights/{id}/dismiss',
  operationId: 'dismissInsight',
  tags: ['insights'],
  summary: 'Dismiss an insight card (a UI state, not brain learning)',
  security: bearerSecurity,
  request: { params: InsightParamsSchema },
  responses: {
    200: {
      description: 'The insight is dismissed',
      content: {
        'application/json': { schema: okEnvelope(InsightDismissDataSchema) },
      },
    },
    404: { description: 'No such insight in this workspace', ...apiError },
  },
});

// The draft-from-insight result: the id of the PENDING ProposedAction created
// (or the pre-existing one if already drafted, idempotent). The founder then
// approves it via the existing POST /proposals/:id/decision path.
export const InsightDraftDataSchema = registry.register(
  'InsightDraft',
  z.object({
    proposedActionId: z.string(),
    insightId: z.string(),
    state: z.enum(['PENDING', 'APPROVED', 'EDITED', 'REJECTED', 'EXECUTED']),
    // The redacted/derived draft summary the feed renders (NEVER a raw body).
    draftSummary: z.string(),
    created: z.boolean(),
  }),
);

export const PostInsightDraftSchema = {
  params: InsightParamsSchema,
  response: InsightDraftDataSchema,
} satisfies RouteSchema;
export type PostInsightDraftSchema = typeof PostInsightDraftSchema;

registry.registerPath({
  method: 'post',
  path: '/insights/{id}/draft',
  operationId: 'draftFromInsight',
  tags: ['insights'],
  summary: 'Draft a reply from an actionable insight (creates a PENDING proposal)',
  security: bearerSecurity,
  request: { params: InsightParamsSchema },
  responses: {
    200: {
      description: 'A PENDING draft_and_send_email proposal paired to the insight',
      content: {
        'application/json': { schema: okEnvelope(InsightDraftDataSchema) },
      },
    },
    404: { description: 'No such (actionable) insight in this workspace', ...apiError },
  },
});

// ---------------------------------------------------------------------------
// Proposals list (M5b). GET /proposals?status=PENDING returns the pending
// drafted actions the feed renders as ProposalCards. The existing
// POST /proposals/:id/decision is UNCHANGED. authRequired:true, session-scoped.
//
// PRIVACY (database.md section 4): draftSummary is a REDACTED/DERIVED one-line
// summary, never the real send body. The connector composes / re-fetches the
// live body at act time; the ledger stores a redacted sentinel.
// ---------------------------------------------------------------------------

export const ProposalItemSchema = z.object({
  id: z.string(),
  actionType: z.string(),
  insightId: z.string().nullable(),
  // A DERIVED one-line summary of the drafted action (no raw body).
  draftSummary: z.string(),
  // The editable fields the founder may tweak on EDIT (derived; no raw body).
  // For draft_and_send_email this is { subject, body } (a derived reply).
  editableDraft: z.unknown(),
  createdAt: z.string(),
  state: z.enum(['PENDING', 'APPROVED', 'EDITED', 'REJECTED', 'EXECUTED']),
});

export const ProposalsDataSchema = registry.register(
  'Proposals',
  z.object({
    proposals: z.array(ProposalItemSchema),
  }),
);

export const ProposalsQuerySchema = z.object({
  status: z
    .enum(['PENDING', 'APPROVED', 'EDITED', 'REJECTED', 'EXECUTED'])
    .optional()
    .openapi({ param: { name: 'status', in: 'query' } }),
});

export const GetProposalsSchema = {
  querystring: ProposalsQuerySchema,
  response: ProposalsDataSchema,
} satisfies RouteSchema;
export type GetProposalsSchema = typeof GetProposalsSchema;

registry.registerPath({
  method: 'get',
  path: '/proposals',
  operationId: 'listProposals',
  tags: ['proposals'],
  summary: 'List drafted actions for the feed (redacted summaries; default PENDING)',
  security: bearerSecurity,
  request: { query: ProposalsQuerySchema },
  responses: {
    200: {
      description: "The drafted actions for the session's workspace",
      content: {
        'application/json': { schema: okEnvelope(ProposalsDataSchema) },
      },
    },
    401: { description: 'Unauthorized', ...apiError },
  },
});

// ---------------------------------------------------------------------------
// Brain read surface (M5b). The "it already gets my business" proof surface. All
// authRequired:true, session-scoped, DERIVED rows only. The entity DETAIL routes
// through the M2 get_entity tool body (UI/agent parity: the brain view reads the
// same typed tool body the loop reads); the list + summaries are thin scoped
// reads (no tool exists for a list).
//
// PRIVACY (database.md section 2): derived entity labels (entityKey is the
// opaque/hashed handle), BrainFact.statement, Summary.summaryText, and
// breadcrumbs only. NO raw body / subject / name / address.
// ---------------------------------------------------------------------------

export const BrainEntityItemSchema = z.object({
  id: z.string(),
  // The opaque/derived entity handle (e.g. a first-name or hashed key), never a
  // raw display name or email address.
  label: z.string(),
  kind: z.string(),
  // The re-fetch handle.
  breadcrumb: z.unknown(),
});

export const BrainEntitiesDataSchema = registry.register(
  'BrainEntities',
  z.object({
    entities: z.array(BrainEntityItemSchema),
  }),
);

export const GetBrainEntitiesSchema = {
  response: BrainEntitiesDataSchema,
} satisfies RouteSchema;
export type GetBrainEntitiesSchema = typeof GetBrainEntitiesSchema;

registry.registerPath({
  method: 'get',
  path: '/brain/entities',
  operationId: 'listBrainEntities',
  tags: ['brain'],
  summary: 'List the derived entities in the company brain (derived labels only)',
  security: bearerSecurity,
  responses: {
    200: {
      description: 'The currently-valid derived entities for the workspace',
      content: {
        'application/json': { schema: okEnvelope(BrainEntitiesDataSchema) },
      },
    },
    401: { description: 'Unauthorized', ...apiError },
  },
});

export const BrainEntityParamsSchema = z.object({
  id: z
    .string()
    .min(1)
    .regex(/^\S+$/, 'id must not contain whitespace')
    .openapi({ param: { name: 'id', in: 'path' } }),
});

export const BrainFactItemSchema = z.object({
  id: z.string(),
  factKey: z.string(),
  statement: z.string(),
  validFrom: z.string().nullable(),
  breadcrumb: z.unknown(),
});

export const BrainLinkItemSchema = z.object({
  direction: z.enum(['in', 'out']),
  kind: z.string(),
  entityId: z.string(),
});

export const BrainEntityDetailDataSchema = registry.register(
  'BrainEntityDetail',
  z.object({
    entity: BrainEntityItemSchema,
    facts: z.array(BrainFactItemSchema),
    links: z.array(BrainLinkItemSchema),
    // True when the entity was not found (a typed not-found, never fabricated).
    notFound: z.boolean(),
  }),
);

export const GetBrainEntitySchema = {
  params: BrainEntityParamsSchema,
  response: BrainEntityDetailDataSchema,
} satisfies RouteSchema;
export type GetBrainEntitySchema = typeof GetBrainEntitySchema;

registry.registerPath({
  method: 'get',
  path: '/brain/entities/{id}',
  operationId: 'getBrainEntity',
  tags: ['brain'],
  summary: "Get one entity's currently-valid facts + one-hop links + breadcrumbs",
  security: bearerSecurity,
  request: { params: BrainEntityParamsSchema },
  responses: {
    200: {
      description: 'The entity detail (derived facts + links + breadcrumbs)',
      content: {
        'application/json': { schema: okEnvelope(BrainEntityDetailDataSchema) },
      },
    },
    401: { description: 'Unauthorized', ...apiError },
  },
});

export const BrainSummaryItemSchema = z.object({
  id: z.string(),
  granularity: z.string(),
  summaryText: z.string(),
  breadcrumbs: z.unknown(),
  createdAt: z.string(),
});

export const BrainSummariesDataSchema = registry.register(
  'BrainSummaries',
  z.object({
    summaries: z.array(BrainSummaryItemSchema),
  }),
);

export const GetBrainSummariesSchema = {
  response: BrainSummariesDataSchema,
} satisfies RouteSchema;
export type GetBrainSummariesSchema = typeof GetBrainSummariesSchema;

registry.registerPath({
  method: 'get',
  path: '/brain/summaries',
  operationId: 'listBrainSummaries',
  tags: ['brain'],
  summary: 'List recent derived summaries + breadcrumbs',
  security: bearerSecurity,
  responses: {
    200: {
      description: 'Recent derived summaries for the workspace',
      content: {
        'application/json': { schema: okEnvelope(BrainSummariesDataSchema) },
      },
    },
    401: { description: 'Unauthorized', ...apiError },
  },
});

// Brain graph (the graph visualization page). Nodes are derived entities,
// ranked episodes, and approved facts; edges are participant co-occurrence and
// fact provenance. authRequired:true, session-scoped.
//
// PRIVACY (database.md section 2): node labels are the opaque entityKey
// (entities), a "<provider> · <kind>" derived string (episodes), and the
// derived fact statement truncated to 120 chars (facts). NO participant label,
// personKey, or entity attributes are ever serialized.

export const GraphNodeSchema = z.object({
  // Prefixed node id: entity:<id>, episode:<id>, or fact:<id>.
  id: z.string(),
  type: z.enum(['entity', 'episode', 'fact']),
  // Derived label only (opaque entityKey / provider·kind / truncated statement).
  label: z.string(),
  kind: z.string(),
  provider: z.string().nullable(),
  occurredAt: z.string().nullable(),
  weight: z.number(),
  factCount: z.number(),
  // The re-fetch handle.
  breadcrumb: z.unknown(),
});

export const GraphEdgeSchema = z.object({
  source: z.string(),
  target: z.string(),
  kind: z.string(),
  weight: z.number(),
});

export const BrainGraphDataSchema = registry.register(
  'BrainGraph',
  z.object({
    nodes: z.array(GraphNodeSchema),
    edges: z.array(GraphEdgeSchema),
    // True whenever any cap trimmed the graph (nodes, edges, or scans).
    truncated: z.boolean(),
  }),
);

export const BrainGraphQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .max(200)
    .optional()
    .openapi({ param: { name: 'q', in: 'query' } }),
  seed: z
    .string()
    .regex(/^(entity|episode|fact):\S+$/, 'seed must be a prefixed node id')
    .optional()
    .openapi({ param: { name: 'seed', in: 'query' } }),
});

export const GetBrainGraphSchema = {
  querystring: BrainGraphQuerySchema,
  response: BrainGraphDataSchema,
} satisfies RouteSchema;
export type GetBrainGraphSchema = typeof GetBrainGraphSchema;

registry.registerPath({
  method: 'get',
  path: '/brain/graph',
  operationId: 'getBrainGraph',
  tags: ['brain'],
  summary: 'Get the brain graph (entities, episodes, facts + co-occurrence edges)',
  security: bearerSecurity,
  request: { query: BrainGraphQuerySchema },
  responses: {
    200: {
      description: 'The workspace brain graph (derived labels + breadcrumbs only)',
      content: {
        'application/json': { schema: okEnvelope(BrainGraphDataSchema) },
      },
    },
    401: { description: 'Unauthorized', ...apiError },
  },
});

// ---------------------------------------------------------------------------
// Policies (M10, AC-5 / AC-7): the policy/preference LEARNING thread surface.
// GET /policies?status=proposed|current lists the workspace's ProceduralRecord
// rows the brain view renders (the "policies needing confirmation" list and the
// confirmed ones). POST /policies/:id/decision is the owner's confirm/edit/reject
// of a DERIVED draft: CONFIRM/EDIT promotes it to the authoritative current
// version (so lookup_policy then answers, SR-5); REJECT discards it. The same
// capability is exposed as the decide_policy tool-bus path (agent parity).
// authRequired:true, session-scoped (a workspace cannot decide another's policy).
//
// PRIVACY (BINDING, database.md section 2): the payload is DERIVED text only
// (title + statement are stripEmails-guarded derived/owner wording, no raw body /
// subject / name / address) plus the breadcrumb (the re-fetch handle).
// ---------------------------------------------------------------------------

export const PolicyItemSchema = z.object({
  id: z.string(),
  procedureKey: z.string(),
  // DERIVED title + statement (no raw body / subject / name / address).
  title: z.string(),
  statement: z.string(),
  // PROPOSED (a derived draft needing owner confirmation, SR-5) | APPROVED (the
  // owner-confirmed authoritative current version) | REJECTED.
  status: z.enum(['PROPOSED', 'APPROVED', 'REJECTED']),
  isCurrent: z.boolean(),
  validFrom: z.string().nullable(),
  // The re-fetch handle: { provider, externalId, permalink }. Allowed durable.
  breadcrumb: z.unknown(),
  createdAt: z.string(),
});

export const PoliciesDataSchema = registry.register(
  'Policies',
  z.object({
    policies: z.array(PolicyItemSchema),
  }),
);

// GET /policies?status=proposed (default: the confirmation queue) | current | all.
export const PoliciesQuerySchema = z.object({
  status: z
    .enum(['proposed', 'current', 'all'])
    .optional()
    .openapi({ param: { name: 'status', in: 'query' } }),
});

export const GetPoliciesSchema = {
  querystring: PoliciesQuerySchema,
  response: PoliciesDataSchema,
} satisfies RouteSchema;
export type GetPoliciesSchema = typeof GetPoliciesSchema;

registry.registerPath({
  method: 'get',
  path: '/policies',
  operationId: 'listPolicies',
  tags: ['policies'],
  summary: 'List policy/procedure records (default: PROPOSED drafts needing confirmation)',
  security: bearerSecurity,
  request: { query: PoliciesQuerySchema },
  responses: {
    200: {
      description: "The policy/procedure records for the session's workspace",
      content: {
        'application/json': { schema: okEnvelope(PoliciesDataSchema) },
      },
    },
    401: { description: 'Unauthorized', ...apiError },
  },
});

export const PolicyParamsSchema = z.object({
  id: z
    .string()
    .min(1)
    .regex(/^\S+$/, 'id must not contain whitespace')
    .openapi({ param: { name: 'id', in: 'path' } }),
});

export const PolicyDecisionBodySchema = z
  .object({
    decision: z.enum(['CONFIRM', 'EDIT', 'REJECT']),
    // The owner's authoritative wording, required only when decision === 'EDIT'.
    editedStatement: z.string().min(1).optional(),
  })
  // An EDIT implies a non-empty editedStatement (mirrors the proposal-decision
  // refine). Reject at the transport boundary (400) so an EDIT never reaches the
  // service with no statement to make authoritative.
  .refine(
    (b) =>
      b.decision !== 'EDIT' ||
      (typeof b.editedStatement === 'string' && b.editedStatement.trim().length > 0),
    {
      message: 'EDIT requires a non-empty editedStatement',
      path: ['editedStatement'],
    },
  );

export const PolicyDecisionDataSchema = registry.register(
  'PolicyDecision',
  z.object({
    procedureId: z.string(),
    // The authoritative current row id after the decision (same id on CONFIRM, a
    // NEW id on EDIT, the draft id on REJECT).
    currentId: z.string(),
    status: z.enum(['APPROVED', 'REJECTED']),
    procedureKey: z.string(),
    title: z.string(),
    // The authoritative DERIVED statement (the confirmed or edited wording).
    statement: z.string(),
  }),
);

export const PostPolicyDecisionSchema = {
  params: PolicyParamsSchema,
  body: PolicyDecisionBodySchema,
  response: PolicyDecisionDataSchema,
} satisfies RouteSchema;
export type PostPolicyDecisionSchema = typeof PostPolicyDecisionSchema;

registry.registerPath({
  method: 'post',
  path: '/policies/{id}/decision',
  operationId: 'decidePolicy',
  tags: ['policies'],
  summary: 'Confirm, edit, or reject a derived policy/procedure draft (the learning thread)',
  security: bearerSecurity,
  request: {
    params: PolicyParamsSchema,
    body: {
      content: {
        'application/json': { schema: PolicyDecisionBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: 'The policy decision was recorded (authoritative version updated)',
      content: {
        'application/json': {
          schema: okEnvelope(PolicyDecisionDataSchema),
        },
      },
    },
    400: { description: 'EDIT requires a non-empty editedStatement', ...apiError },
    404: { description: 'No such policy in this workspace', ...apiError },
    409: { description: 'The policy is not a current PROPOSED draft', ...apiError },
  },
});

// ---------------------------------------------------------------------------
// Company-skill registry: import -> approve -> activate workflow.
// These paths are workspace-scoped mutations that never touch process-global
// tool registry state. They persist state in CompanySkill / CompanySkillRevision
// rows and only mark one revision ACTIVE at a time.
// ---------------------------------------------------------------------------

export const CompanySkillSchema = registry.register(
  'CompanySkill',
  z.object({
    id: z.string(),
    slug: z.string(),
    displayName: z.string(),
    sourceKind: z.string(),
    sourceUrl: z.string().url().nullable(),
    workspaceId: z.string(),
    activeRevisionId: z.string().nullable(),
  }),
);

export const CompanySkillRevisionStatusSchema = z.enum([
  'draft',
  'validation_failed',
  'validated',
  'approved',
  'active',
  'superseded',
]);

export const CompanySkillRevisionSchema = registry.register(
  'CompanySkillRevision',
  z.object({
    id: z.string(),
    revisionNumber: z.number().int().nonnegative(),
    status: CompanySkillRevisionStatusSchema,
    manifest: z.record(z.string(), z.unknown()),
    validationError: z.string().nullable(),
    workspaceId: z.string(),
    sourceKind: z.string(),
    sourceUrl: z.string().url().nullable(),
  }),
);

export const CompanySkillImportBodySchema = z
  .object({
    slug: z.string().trim().min(1).max(80),
    displayName: z.string().trim().min(1).max(200),
    sourceKind: z.string().trim().min(1).max(64),
    sourceUrl: z.string().url().optional(),
    manifest: z.record(z.string(), z.unknown()).optional(),
  })
  .refine((body) => body.manifest !== undefined || body.sourceUrl !== undefined, {
    message: 'Provide either a manifest payload or sourceUrl.',
    path: ['manifest'],
  });

export const CompanySkillImportDataSchema = registry.register(
  'CompanySkillImportData',
  z.object({
    skill: CompanySkillSchema,
    revision: CompanySkillRevisionSchema,
  }),
);

export const PostCompanySkillImportSchema = {
  body: CompanySkillImportBodySchema,
  response: CompanySkillImportDataSchema,
} satisfies RouteSchema;
export type PostCompanySkillImportSchema = typeof PostCompanySkillImportSchema;

export const CompanySkillRevisionParamsSchema = z.object({
  skillId: z
    .string()
    .min(1)
    .regex(/^\S+$/u, 'skillId must not contain whitespace')
    .openapi({ param: { name: 'skillId', in: 'path' } }),
  revisionId: z
    .string()
    .min(1)
    .regex(/^\S+$/u, 'revisionId must not contain whitespace')
    .openapi({ param: { name: 'revisionId', in: 'path' } }),
});

export const CompanySkillActivationDataSchema = registry.register(
  'CompanySkillActivation',
  z.object({
    skill: z.object({
      id: z.string(),
      slug: z.string(),
      activeRevisionId: z.string().nullable(),
    }),
    revision: z.object({
      id: z.string(),
      status: CompanySkillRevisionStatusSchema,
      workspaceId: z.string(),
      revisionNumber: z.number().int().nonnegative(),
    }),
    previousRevisionId: z.string().nullable(),
  }),
);

export const PostCompanySkillApproveSchema = {
  params: CompanySkillRevisionParamsSchema,
  response: CompanySkillRevisionSchema,
} satisfies RouteSchema;
export type PostCompanySkillApproveSchema = typeof PostCompanySkillApproveSchema;

export const PostCompanySkillActivateSchema = {
  params: CompanySkillRevisionParamsSchema,
  response: CompanySkillActivationDataSchema,
} satisfies RouteSchema;
export type PostCompanySkillActivateSchema = typeof PostCompanySkillActivateSchema;

registry.registerPath({
  method: 'post',
  path: '/company-skills/import',
  operationId: 'importCompanySkill',
  tags: ['company-skills'],
  summary: 'Create a staged company-skill revision payload in the workspace',
  security: bearerSecurity,
  request: {
    body: {
      content: {
        'application/json': { schema: CompanySkillImportBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: 'Company skill revision persisted (validated or validation_failed)',
      content: {
        'application/json': { schema: okEnvelope(CompanySkillImportDataSchema) },
      },
    },
    400: {
      description: 'Missing slug/displayName/sourceKind or both manifest/sourceUrl were omitted/invalid',
      ...apiError,
    },
  },
});

registry.registerPath({
  method: 'post',
  path: '/company-skills/{skillId}/revisions/{revisionId}/approve',
  operationId: 'approveCompanySkillRevision',
  tags: ['company-skills'],
  summary: 'Approve a validated company-skill revision',
  security: bearerSecurity,
  request: {
    params: CompanySkillRevisionParamsSchema,
  },
  responses: {
    200: {
      description: 'Company skill revision approved',
      content: {
        'application/json': { schema: okEnvelope(CompanySkillRevisionSchema) },
      },
    },
    404: { description: 'No matching company-skill revision in this workspace', ...apiError },
    409: {
      description: 'Revision cannot be approved unless it is currently validated',
      ...apiError,
    },
  },
});

registry.registerPath({
  method: 'post',
  path: '/company-skills/{skillId}/revisions/{revisionId}/activate',
  operationId: 'activateCompanySkillRevision',
  tags: ['company-skills'],
  summary: 'Activate an approved company-skill revision',
  security: bearerSecurity,
  request: {
    params: CompanySkillRevisionParamsSchema,
  },
  responses: {
    200: {
      description: 'Approved revision activated and previous active revision superseded',
      content: {
        'application/json': { schema: okEnvelope(CompanySkillActivationDataSchema) },
      },
    },
    404: {
      description: 'No matching company-skill or revision in this workspace',
      ...apiError,
    },
    409: {
      description: 'Revision cannot be activated until approved',
      ...apiError,
    },
  },
});

// ---------------------------------------------------------------------------
// Billing (single platform plan: $200/mo, 14-day trial). Dormant: the signup
// paywall has been removed (no /billing route, no RequireSubscription guard), so
// these endpoints are unwired from the web flow but kept for re-enablement. POST
// /billing/checkout and POST /billing/portal return a Stripe-hosted URL; GET
// /billing/status returns subscription status + entitlement.
// All authRequired:true and session-scoped (SR-1: workspaceId from the session,
// never the body). The Stripe webhook (POST /billing/webhook) is registered
// directly on Fastify (raw body + signature verify) and is intentionally NOT in
// the spec: it is a machine-to-machine endpoint, not part of the client SDK.
// ---------------------------------------------------------------------------

export const CheckoutUrlDataSchema = registry.register(
  'CheckoutUrl',
  z.object({ url: z.string().url() }),
);

export const PostCheckoutSchema = {
  response: CheckoutUrlDataSchema,
} satisfies RouteSchema;
export type PostCheckoutSchema = typeof PostCheckoutSchema;

registry.registerPath({
  method: 'post',
  path: '/billing/checkout',
  operationId: 'createCheckout',
  tags: ['billing'],
  summary: 'Start a Stripe Checkout session for the $200/mo subscription (14-day trial)',
  security: bearerSecurity,
  responses: {
    200: {
      description: 'A Stripe Checkout URL to redirect the browser to',
      content: {
        'application/json': { schema: okEnvelope(CheckoutUrlDataSchema) },
      },
    },
    409: { description: 'The workspace already has an active subscription', ...apiError },
  },
});

export const PortalUrlDataSchema = registry.register(
  'PortalUrl',
  z.object({ url: z.string().url() }),
);

export const PostPortalSchema = {
  response: PortalUrlDataSchema,
} satisfies RouteSchema;
export type PostPortalSchema = typeof PostPortalSchema;

registry.registerPath({
  method: 'post',
  path: '/billing/portal',
  operationId: 'createPortal',
  tags: ['billing'],
  summary: 'Open the Stripe billing portal (update card / cancel) for the workspace',
  security: bearerSecurity,
  responses: {
    200: {
      description: 'A Stripe billing-portal URL to redirect the browser to',
      content: {
        'application/json': { schema: okEnvelope(PortalUrlDataSchema) },
      },
    },
    409: { description: 'The workspace has no Stripe customer yet (checkout first)', ...apiError },
  },
});

export const BillingStatusDataSchema = registry.register(
  'BillingStatus',
  z.object({
    // null when the workspace has never started a checkout.
    status: z.string().nullable(),
    entitled: z.boolean(),
    currentPeriodEnd: z.string().nullable(),
    cancelAtPeriodEnd: z.boolean(),
  }),
);

export const GetBillingStatusSchema = {
  response: BillingStatusDataSchema,
} satisfies RouteSchema;
export type GetBillingStatusSchema = typeof GetBillingStatusSchema;

registry.registerPath({
  method: 'get',
  path: '/billing/status',
  operationId: 'getBillingStatus',
  tags: ['billing'],
  summary: 'Current subscription status + entitlement for the workspace',
  security: bearerSecurity,
  responses: {
    200: {
      description: 'The workspace billing status',
      content: {
        'application/json': { schema: okEnvelope(BillingStatusDataSchema) },
      },
    },
  },
});

// ---------------------------------------------------------------------------
// CON-34 self-host license (PR2, CON-51): offline-license import + status.
// Control-plane only: these payloads carry license metadata (tier / expiry / grace /
// limits-vs-usage), NEVER brain data. The status surface drives the console banner;
// the import endpoint verifies a pasted/uploaded signed token against the bundled
// trust bundle and persists it.
// ---------------------------------------------------------------------------

// The evaluated license state surfaced to the console + app banner. A READ shape:
// it reports state, it never gates a request.
export const LicenseStatusDataSchema = registry.register(
  'LicenseStatus',
  z.object({
    // True when the license layer is armed (selfhost mode). In cloud it is dormant.
    armed: z.boolean(),
    // Present when armed: the degradation state machine result.
    status: z
      .enum(['active', 'grace', 'degraded', 'unlicensed', 'frozen'])
      .nullable(),
    writes: z.enum(['allow', 'block']).nullable(),
    tier: z.string().nullable(),
    expiresAt: z.string().nullable(),
    graceDaysRemaining: z.number().int().nonnegative(),
    banner: z.string().nullable(),
    // Limits-vs-usage for the console (null limit = unmetered).
    usage: z
      .object({
        workspaces: z.number().int().nonnegative(),
        seats: z.number().int().nonnegative(),
        connectors: z.number().int().nonnegative(),
      })
      .nullable(),
    limits: z
      .object({
        max_workspaces: z.number().int().nonnegative(),
        max_seats: z.number().int().nonnegative(),
        max_connectors: z.number().int().nonnegative(),
      })
      .nullable(),
  }),
);

export const GetLicenseStatusSchema = {
  response: LicenseStatusDataSchema,
} satisfies RouteSchema;
export type GetLicenseStatusSchema = typeof GetLicenseStatusSchema;

registry.registerPath({
  method: 'get',
  path: '/license',
  operationId: 'getLicenseStatus',
  tags: ['license'],
  summary: 'Self-host license state (tier, expiry, grace, limits-vs-usage, banner)',
  security: bearerSecurity,
  responses: {
    200: {
      description: 'The evaluated self-host license state',
      content: { 'application/json': { schema: okEnvelope(LicenseStatusDataSchema) } },
    },
  },
});

// The raw signed token is request-only (verified, then the row is persisted). It is
// control-plane metadata (not a secret), but we still never echo the raw token back.
export const ImportLicenseBodySchema = z.object({
  token: z.string().min(1),
});

export const PostLicenseImportSchema = {
  body: ImportLicenseBodySchema,
  response: LicenseStatusDataSchema,
} satisfies RouteSchema;
export type PostLicenseImportSchema = typeof PostLicenseImportSchema;

registry.registerPath({
  method: 'post',
  path: '/license/import',
  operationId: 'importLicense',
  tags: ['license'],
  summary: 'Import a signed offline license (verify against the bundled trust bundle, persist)',
  security: bearerSecurity,
  request: {
    body: {
      content: { 'application/json': { schema: ImportLicenseBodySchema } },
    },
  },
  responses: {
    200: {
      description: 'License imported; the new evaluated state',
      content: { 'application/json': { schema: okEnvelope(LicenseStatusDataSchema) } },
    },
  },
});

// -- Document builder -------------------------------------------------------
export function buildOpenApiDocument() {
  const generator = new OpenApiGeneratorV31(registry.definitions);
  return generator.generateDocument({
    openapi: '3.1.0',
    info: {
      title: 'ConnectAI API',
      version: '0.1.0',
      description: 'HTTP API for the ConnectAI company brain (MVP-0 scaffold).',
    },
    servers: [{ url: '/', description: 'API root' }],
  });
}
