// Ported from FairShareEstate functions/src/transport/rest/types.ts.
// The typed-router authoring contract: defineRoute captures TSchema so a handler's
// input (ApiRequest) AND output (ApiResponse) are compiler-checked against the same
// zod schemas that drive validation and the emitted OpenAPI spec.
//
// Deviation from the source: RouteOptions is trimmed to authRequired/streaming/rateLimit
// (the FairShareEstate billing/terms/mfa flags do not exist in the connectai MVP surface).

import type { ZodType } from "zod";
import type { IncomingMessage } from "node:http";
import type { AppLogger } from "../application/context.js";

// -- Infer helper -----------------------------------------------------------
// Single utility type that extracts the output type from any Zod schema.
export type Infer<T> = T extends ZodType<infer U> ? U : never;

// -- Schema bundle per route ------------------------------------------------
export interface RouteSchema {
  body?: ZodType;
  params?: ZodType;
  querystring?: ZodType;
  response: ZodType; // 200/201 shape -- drives handler return type AND OpenAPI
}

// -- Type inference from RouteSchema ----------------------------------------
export type InferBody<T extends RouteSchema> = T["body"] extends ZodType
  ? Infer<T["body"]>
  : undefined;

export type InferParams<T extends RouteSchema> = T["params"] extends ZodType
  ? Infer<T["params"]>
  : Record<string, never>;

export type InferQuery<T extends RouteSchema> = T["querystring"] extends ZodType
  ? Infer<T["querystring"]>
  : Record<string, never>;

export type InferResponseData<T extends RouteSchema> = Infer<T["response"]>;

// -- Response wrapper -------------------------------------------------------
// Accepts either a plain data type or a RouteSchema.
type ResolveData<T> = T extends RouteSchema ? InferResponseData<T> : T;

export type ApiResponse<T> =
  | { ok: true; data: ResolveData<T> }
  | {
      ok: false;
      error: {
        code: string;
        message: string;
        details?: unknown;
        statusHint?: number;
      };
    };

// -- Api request ------------------------------------------------------------
// The object handlers receive. Fully validated before the handler runs.
export interface ApiRequest<TSchema extends RouteSchema = RouteSchema> {
  params: InferParams<TSchema>;
  query: InferQuery<TSchema>;
  body: InferBody<TSchema>;
  userId: string; // attached by the auth hook (empty string on authRequired:false routes)
  workspaceId: string; // attached by the auth hook; the session-bound tenant (SR-1). Empty on authRequired:false routes
  userEmail?: string; // attached by auth
  requestId: string; // unique per request
  raw: IncomingMessage; // escape hatch for streaming / rawBody
  logger?: AppLogger; // per-request structured logger (Fastify request.log); services log boundary errors here (sec-0)
}

// -- Route options ----------------------------------------------------------
// Trimmed to the connectai MVP surface.
//
// authRequired is ENFORCED (F1 auth/tenancy spine): the adapter stashes it on the Fastify
// route `config` and the onRequest auth hook (middleware/auth.ts) reads it. Default true: a
// route is protected unless it opts out with authRequired:false (e.g. /health, /auth/session,
// /auth/signout). A protected route with no valid Bearer token gets a 401 envelope and the
// handler never runs.
//
// streaming and rateLimit remain RESERVED / NOT YET ENFORCED. The adapter still THROWS at
// registration time if either is set to an enforcing value, to avoid a false sense of
// protection; they will be wired up in a later stage.
export interface RouteOptions {
  authRequired?: boolean; // enforced by the onRequest auth hook; default true (opt out with false)
  streaming?: boolean; // reserved (would bypass JSON response wrapping); registration throws if true today
  rateLimit?: { key: string; maxRequests: number; windowMs: number }; // reserved; registration throws if set today
}

// -- Route entry ------------------------------------------------------------
// Handler request type AND return type are both derived from TSchema.
export interface RouteEntry<TSchema extends RouteSchema = RouteSchema> {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string; // relative to basePath, e.g. '/:id'
  summary: string;
  tags: string[];
  schema: TSchema;
  handler: (req: ApiRequest<TSchema>) => Promise<ApiResponse<TSchema>>;
  options?: RouteOptions;
}

// -- Controller definition --------------------------------------------------
export interface ControllerDefinition {
  basePath: string; // e.g. '/workspaces'
  routes: RouteEntry[];
}

// -- Route builder ----------------------------------------------------------
// Identity function that captures TSchema so the handler's input AND output
// are compiler-checked.
export function defineRoute<TSchema extends RouteSchema>(
  entry: RouteEntry<TSchema>,
): RouteEntry<TSchema> {
  return entry;
}
