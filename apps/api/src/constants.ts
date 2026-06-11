// Ported (trimmed) from FairShareEstate functions/src/constants.ts.
// The connectai MVP surface: HTTP methods, HTTP status codes, the shared error-code
// vocabulary, and default error messages. Frozen contract: PLAN.md §2.2.

export const HTTP_METHOD = {
  GET: "GET",
  POST: "POST",
  PUT: "PUT",
  DELETE: "DELETE",
} as const;

export type HttpMethod = (typeof HTTP_METHOD)[keyof typeof HTTP_METHOD];

export const STATUS = {
  ok: 200,
  created: 201,
  noContent: 204,
  badRequest: 400,
  unauthorized: 401,
  forbidden: 403,
  notFound: 404,
  conflict: 409,
  // 410 Gone: the resource is permanently gone / the surface has self-disabled. The bootstrap
  // setup surface returns this once an operator exists (the tamper-evident latch): the instance is
  // already configured, so the first-admin provisioning endpoint is permanently closed.
  gone: 410,
  tooManyRequests: 429,
  internal: 500,
} as const;

export const ERROR_CODE = {
  unauthorized: "unauthorized",
  forbidden: "forbidden",
  badRequest: "bad_request",
  validationFailed: "validation_failed",
  notFound: "not_found",
  conflict: "conflict",
  // The bootstrap setup surface is permanently closed because the instance is already configured.
  gone: "already_configured",
  internal: "internal_error",
  rateLimited: "rate_limited",
  // Billing hard gate: the workspace has no active/trialing subscription. The web
  // client keys on this CODE (not the 403 status) to route the user to /billing.
  subscriptionRequired: "subscription_required",
} as const;

export type ErrorCode = (typeof ERROR_CODE)[keyof typeof ERROR_CODE];

export const ERROR_MESSAGE = {
  unauthorized: "Missing or invalid auth token.",
  forbidden: "Insufficient permission for this operation.",
  badRequest: "Bad request.",
  validationFailed: "Invalid request.",
  notFound: "Resource not found.",
  conflict: "Conflict.",
  gone: "This instance is already configured.",
  internal: "Unexpected error in api handler.",
  rateLimited: "Too many requests. Please try again later.",
  subscriptionRequired: "An active subscription is required to use ConnectAI.",
} as const;

export const CONTENT_TYPE = {
  json: "application/json",
} as const;
