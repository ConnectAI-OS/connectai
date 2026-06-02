// OpenAPI registry + the single source of zod schemas for every route.
// Ported from FairShareEstate functions/src/openapi/spec.ts (registry setup, okEnvelope,
// registerPath). The route zod schemas are authored ONCE here and imported by BOTH the
// routes (transport validation + handler typing) and the registerPath calls (spec emit),
// so there is no drift between what the API validates and what the spec advertises.

import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
  extendZodWithOpenApi,
} from "@asteasolutions/zod-to-openapi";
import * as zod from "zod";
import type { RouteSchema } from "../transport/types.js";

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
registry.registerComponent("securitySchemes", "bearerAuth", {
  type: "http",
  scheme: "bearer",
  bearerFormat: "Firebase id token",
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
  "ApiError",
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
    "application/json": {
      schema: ApiErrorSchema,
    },
  },
} as const;

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

export const HealthDataSchema = registry.register(
  "HealthStatus",
  z.object({
    service: z.literal("cobrain-api"),
    status: z.literal("ok"),
  }),
);

// RouteSchema consumed by routes/health.ts (transport validation + handler typing).
export const GetHealthSchema = {
  response: HealthDataSchema,
} satisfies RouteSchema;
export type GetHealthSchema = typeof GetHealthSchema;

registry.registerPath({
  method: "get",
  path: "/health",
  operationId: "getHealth",
  tags: ["meta"],
  summary: "Liveness/readiness probe",
  responses: {
    200: {
      description: "Service is healthy",
      content: {
        "application/json": {
          schema: okEnvelope(HealthDataSchema),
        },
      },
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
    .regex(/^\S+$/, "id must not contain whitespace")
    .openapi({ param: { name: "id", in: "path" } }),
});

export const WorkspaceDataSchema = registry.register(
  "Workspace",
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
  method: "get",
  path: "/workspaces/{id}",
  operationId: "getWorkspace",
  tags: ["workspaces"],
  summary: "Get a workspace by id",
  security: bearerSecurity,
  request: {
    params: WorkspaceParamsSchema,
  },
  responses: {
    200: {
      description: "Workspace details",
      content: {
        "application/json": {
          schema: okEnvelope(WorkspaceDataSchema),
        },
      },
    },
    404: {
      description: "Workspace not found",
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
  "AuthOk",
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

registry.registerPath({
  method: "post",
  path: "/auth/session",
  operationId: "createSession",
  tags: ["auth"],
  summary: "Exchange a Firebase id token for a session cookie",
  request: {
    body: {
      content: {
        "application/json": { schema: SessionBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: "Session established",
      content: {
        "application/json": {
          schema: okEnvelope(AuthOkDataSchema),
        },
      },
    },
    401: {
      description: "Invalid token",
      ...apiError,
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/auth/signout",
  operationId: "signout",
  tags: ["auth"],
  summary: "Clear the session cookie",
  responses: {
    200: {
      description: "Session cleared",
      content: {
        "application/json": {
          schema: okEnvelope(AuthOkDataSchema),
        },
      },
    },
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
    .regex(/^\S+$/, "id must not contain whitespace")
    .openapi({ param: { name: "id", in: "path" } }),
});

export const ProposalDecisionBodySchema = z
  .object({
    decision: z.enum(["APPROVE", "EDIT", "REJECT"]),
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
      b.decision !== "EDIT" ||
      (b.editedPayload !== undefined &&
        b.editedPayload !== null &&
        !(
          typeof b.editedPayload === "object" &&
          Object.keys(b.editedPayload as object).length === 0
        )),
    {
      message: "EDIT requires a non-empty editedPayload",
      path: ["editedPayload"],
    },
  );

export const ProposalDecisionDataSchema = registry.register(
  "ProposalDecision",
  z.object({
    proposedActionId: z.string(),
    state: z.enum(["PENDING", "APPROVED", "EDITED", "REJECTED", "EXECUTED"]),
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
  method: "post",
  path: "/proposals/{id}/decision",
  operationId: "decideProposal",
  tags: ["proposals"],
  summary: "Approve, edit, or reject a proposed action",
  security: bearerSecurity,
  request: {
    params: ProposalParamsSchema,
    body: {
      content: {
        "application/json": { schema: ProposalDecisionBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: "Decision recorded (and act executed on approve/edit)",
      content: {
        "application/json": {
          schema: okEnvelope(ProposalDecisionDataSchema),
        },
      },
    },
    403: {
      description: "Proposal rejected / cross-tenant denied",
      ...apiError,
    },
    404: {
      description: "No such proposal in this workspace",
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
    }),
  ),
});

export const CoverageStampSchema = z.object({
  earliestCovered: z.string().nullable(),
  backfilling: z.boolean(),
});

export const QueryDataSchema = registry.register(
  "QueryAnswer",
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
    // Present only on a decline; names the decline texture.
    reason: z
      .enum(["no-grounding", "coverage-limit", "stale", "ambiguous"])
      .optional(),
  }),
);

export const PostQuerySchema = {
  body: QueryBodySchema,
  response: QueryDataSchema,
} satisfies RouteSchema;
export type PostQuerySchema = typeof PostQuerySchema;

registry.registerPath({
  method: "post",
  path: "/query",
  operationId: "answerQuestion",
  tags: ["query"],
  summary: "Answer a natural-language question grounded in the company brain",
  security: bearerSecurity,
  request: {
    body: {
      content: {
        "application/json": { schema: QueryBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: "A grounded answer with citations",
      content: {
        "application/json": {
          schema: okEnvelope(QueryDataSchema),
        },
      },
    },
    401: {
      description: "Unauthorized",
      ...apiError,
    },
    500: {
      description: "Retrieval or inference failure",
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
  // The external provider enum (GMAIL | GOOGLE_CALENDAR). A non-PII identifier.
  provider: z.enum(["GMAIL", "GOOGLE_CALENDAR"]),
  // The connection lifecycle status (NOT_CONNECTED | PENDING | READY |
  // ACTION_REQUIRED). Non-PII metadata only.
  status: z.enum(["NOT_CONNECTED", "PENDING", "READY", "ACTION_REQUIRED"]),
});

export const ConnectionsDataSchema = registry.register(
  "Connections",
  z.object({
    connections: z.array(ConnectionItemSchema),
  }),
);

export const GetConnectionsSchema = {
  response: ConnectionsDataSchema,
} satisfies RouteSchema;
export type GetConnectionsSchema = typeof GetConnectionsSchema;

registry.registerPath({
  method: "get",
  path: "/connections",
  operationId: "listConnections",
  tags: ["connections"],
  summary: "List the workspace's provider connections (provider + status only)",
  security: bearerSecurity,
  responses: {
    200: {
      description: "The provider connections for the session's workspace",
      content: {
        "application/json": {
          schema: okEnvelope(ConnectionsDataSchema),
        },
      },
    },
    401: {
      description: "Unauthorized",
      ...apiError,
    },
  },
});

// -- Document builder -------------------------------------------------------
export function buildOpenApiDocument() {
  const generator = new OpenApiGeneratorV31(registry.definitions);
  return generator.generateDocument({
    openapi: "3.1.0",
    info: {
      title: "CoBrain API",
      version: "0.1.0",
      description: "HTTP API for the CoBrain company brain (MVP-0 scaffold).",
    },
    servers: [{ url: "/", description: "API root" }],
  });
}
