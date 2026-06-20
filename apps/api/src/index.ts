// ConnectAI API bootstrap. Builds Fastify, registers CORS (scoped to WEB_ORIGIN), mounts the
// controllers via the typed-router adapter, connects Prisma (fail-fast on bad DATABASE_URL),
// and listens on API_PORT (default 4000) on 0.0.0.0. Handles graceful shutdown on
// SIGTERM/SIGINT (close Fastify -> disconnect Prisma) and crashes loudly+non-zero on
// unhandled rejections / uncaught exceptions.

import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import cookie from "@fastify/cookie";
import {
  prisma as defaultPrisma,
  createDatabaseLedgerPort,
} from "@connectai/database";
import type { PrismaClient } from "@connectai/database";
import {
  registerActionTools,
  registerToolIfAbsent,
  setLedgerPort,
} from "@connectai/tool-bus";
import { assertDeploymentInferenceCoherent, resolveDeploymentMode } from "@connectai/inference";
import { registerControllers } from "./transport/fastify-adapter.js";
import { createAuthHook } from "./middleware/auth.js";
import { createLicenseGuardHook } from "./middleware/license-guard.js";
import { createEntitlementHook } from "./middleware/entitlement.js";
import { resolveAuthMode } from "./auth/auth-mode.js";
import { getSetupToken } from "./auth/setup-token.js";
import { isNonProdEnv } from "./lib/env-mode.js";
import { createHealthRoutes } from "./routes/health.js";
import { createWorkspaceRoutes } from "./routes/workspaces.js";
import { createQueryRoutes } from "./routes/query.js";
import { createChatsRoutes } from "./routes/chats.js";
import { createProposalsRoutes } from "./routes/proposals.js";
import { createConnectionsRoutes } from "./routes/connections.js";
import { createInsightsRoutes } from "./routes/insights.js";
import { createBrainRoutes } from "./routes/brain.js";
import { createPoliciesRoutes } from "./routes/policies.js";
import { createLicenseRoutes } from "./routes/license.js";
import { resolveRealOrStubActPort } from "./application/approval/real-or-stub-act-port.js";
import { registerQueryToolBodies } from "./application/services/query/tools/index.js";
import { disconnectSourceToolBody } from "./application/services/connections/disconnect-tool.js";
import { decidePolicyToolBody } from "./application/services/policy/decide-policy-tool.js";
import { registerAuthRoutes } from "./routes/auth/index.js";
import { registerConfigRoute } from "./routes/config.js";
import { registerBootstrapRoutes } from "./routes/bootstrap.js";
import { registerSetupInferenceRoutes } from "./routes/setup-inference.js";
import { registerOAuthRoutes } from "./routes/oauth/index.js";
import { registerMcpRoutes } from "./routes/mcp/index.js";
import { registerMcpOAuthRoutes } from "./routes/mcp/oauth/index.js";
import { registerMcpRateLimit } from "./routes/mcp/rate-limit.js";
import { registerConnectedAgentsRoutes } from "./routes/mcp/oauth/consents.js";
import { registerAccessTokenRoutes } from "./routes/mcp/oauth/pat.js";
import { webOrigins, webOriginHasWildcard } from "./routes/oauth/request-origin.js";
import { registerToolRequestRoutes } from "./routes/tool-requests/index.js";
import { createBillingRoutes } from "./routes/billing/index.js";
import { registerBillingWebhook } from "./routes/billing/webhook.js";

// Boot-time fail-fast for the dev-only connector-stub backdoor env var. The
// dev-stub act port (COBRAIN_DEV_STUB_ACT) is gated fail-closed on isNonProdEnv()
// at the use site, but we additionally REFUSE TO BOOT if it is set while this is
// NOT a recognized development environment. This guarantees the backdoor env can
// never silently ship to (or run in) production: a misconfigured prod deploy
// crashes loudly at boot instead of running with the gate merely off. (Auth has
// no dev backdoor: identity is ALWAYS resolved via Firebase, against the local
// Auth emulator in dev and real tokens in prod.)
function assertNoBackdoorEnvInProd(): void {
  if (isNonProdEnv()) return;
  const armed: string[] = [];
  if (process.env["COBRAIN_DEV_STUB_ACT"]) armed.push("COBRAIN_DEV_STUB_ACT");
  // M1 (MCP): the static dev bearer is a backdoor (a shared secret that maps
  // straight to a workspace). It resolves only under isNonProdEnv() at the use
  // site, and here we additionally refuse to BOOT if it is set outside a dev
  // environment, so it can never silently ship to production. The real principal
  // in prod comes from the M2 OAuth-minted, workspace-scoped JWT.
  if (process.env["MCP_DEV_TOKEN"]) armed.push("MCP_DEV_TOKEN");
  if (armed.length === 0) return;
  throw new Error(
    `refusing to start: the dev-only act backdoor env is set but this is not a ` +
      `development environment (NODE_ENV=${JSON.stringify(process.env["NODE_ENV"])}, ` +
      `set: ${armed.join(", ")}). Unset these vars or set NODE_ENV=development/test.`,
  );
}

// ADR-5 boot emission (UX/correctness fix): on an UNCONFIGURED self-host instance, eagerly resolve
// the one-time setup token at BOOT so it is printed to stdout (`docker logs`) at startup, instead of
// lazily on the first POST /bootstrap/setup (which an operator cannot trigger without first knowing
// the token). getSetupToken() generates-persists-and-emits-once on first boot; on a later boot it
// reads the stored token back WITHOUT re-emitting. The emission only happens (a) in AUTH_MODE=local,
// (b) when NO operator exists yet, and (c) when there is no SETUP_TOKEN env override (the operator
// already holds that value; it is never logged). Returns true iff the token was resolved (emission
// path entered), so a test can assert the gating without scraping stdout.
export async function emitSetupTokenAtBootIfUnconfigured(
  prisma: PrismaClient = defaultPrisma,
): Promise<boolean> {
  // (a) Only the self-host local mode has a bootstrap setup token; firebase/oidc have no concept.
  if (resolveAuthMode() !== "local") return false;
  // (c) The operator-provided override is used verbatim and NEVER logged; nothing to emit.
  if (process.env["SETUP_TOKEN"]?.trim()) return false;
  // (b) Only emit while the instance is unconfigured (no operator). Once an operator exists the
  // bootstrap surface is closed (410), so re-printing a (now-defunct) token would be noise + a leak.
  const configured = (await prisma.user.count()) > 0;
  if (configured) return false;
  // Resolve (generate-persist-emit on first boot, or read-without-re-emit on a later boot). The
  // one-time stdout emission is internal to getSetupToken (emitOnce), guarded so it prints exactly
  // once across the life of a generated token.
  await getSetupToken();
  return true;
}

// Accept an injected Prisma client (defaults to the process-wide singleton). Integration tests
// pass a factory-built client bound to their throwaway DB (cf-1) so they never depend on, or
// race to bind, the shared singleton's DATABASE_URL.
export function buildServer(prisma: PrismaClient = defaultPrisma): FastifyInstance {
  // SECURITY: fail-fast before constructing anything. A backdoor env set outside
  // a dev environment is a misconfiguration we refuse to run with.
  assertNoBackdoorEnvInProd();

  // S3 / sec-1: refuse to boot a HALF-CONFIGURED self-host instance. If a
  // self-host inference provider (COBRAIN_INFERENCE_PROVIDER=ollama|byo) is set
  // while COBRAIN_DEPLOYMENT_MODE != selfhost, the fail-closed inference privacy
  // guard is DORMANT (it only arms in selfhost mode), so the box would silently
  // run in cloud mode with the guard OFF. Crash loudly instead. Cloud/prod boot
  // (no self-host inference signal) is a no-op.
  assertDeploymentInferenceCoherent();

  const app = Fastify({ logger: true });

  // M2 register wiring (doc option (a), documented in
  // application/services/query/tools/index.ts): register the 2 write ACTIONS
  // (F5/F7's surface) plus the 8 REAL apps/api query-tool bodies. We do NOT call
  // registerAllTools() (which would also register the queries.ts
  // `stubQueryExecute` query tools); the real bodies own the
  // `semantic_search`/`query_facts`/... names instead. The gmail-live
  // `answer_question` tool is RETIRED from the boot path (its keyword-only path
  // is subsumed by semantic_search + query_facts under the router). Idempotent,
  // so a second buildServer (tests) does not crash. Every model-visible tool
  // call routes through @connectai/tool-bus's dispatchToolCall after this.
  registerActionTools();
  registerQueryToolBodies();
  // M8-3 (agent parity): the disconnect_source tool body, the tool-bus path that
  // mirrors DELETE /connections/:provider (both call the same disconnectProvider
  // service). Idempotent (registerToolIfAbsent) so a second buildServer is a no-op.
  registerToolIfAbsent(disconnectSourceToolBody);
  // M10 (AC-7, agent parity): the decide_policy tool body, the tool-bus path that
  // mirrors POST /policies/:id/decision (both call the same decidePolicy service).
  // Idempotent (registerToolIfAbsent) so a second buildServer is a no-op.
  registerToolIfAbsent(decidePolicyToolBody);

  // F7: bind the real hashed ActionLedgerEntry writer into the tool bus so the
  // model-driven act path writes through the per-workspace advisory-locked
  // chain (not F6's in-memory default). BOOT-ONLY: this mutates the tool-bus's
  // process-global ledger port once; never per-request (see setLedgerPort docs).
  setLedgerPort(createDatabaseLedgerPort(prisma));

  // rel-4 / api-2: scope CORS to the web origin instead of the permissive default.
  // credentials:true is REQUIRED because the SPA sends fetches with
  // `credentials: 'include'` (so the httpOnly __session cookie rides along for
  // the one OAuth navigation path). Without it the browser blocks the response
  // on the preflight (Access-Control-Allow-Credentials must be 'true' when the
  // request's credentials mode is 'include'). The origin stays scoped to the web
  // origin(s) (NOT '*'), which is mandatory: a wildcard origin is incompatible with
  // credentialed requests.
  //
  // webOrigins() parses WEB_ORIGIN as a COMMA-SEPARATED allowlist (apex + www, a custom
  // domain alongside the platform URL), the SAME source webBase() reads for the OAuth
  // post-connect redirect, so CORS and the redirect can never disagree on the SPA origin.
  // Given an array, @fastify/cors reflects whichever request Origin matches and blocks the
  // rest; a non-listed origin (e.g. a local dev SPA against the prod api) stays blocked.
  // sec-1 (security): a literal "*" in WEB_ORIGIN is a CORS misconfiguration. webOrigins() already
  // DROPS it from the live allowlist (so it never reaches @fastify/cors or the local-mode CSRF gate),
  // but a silent drop hides the misconfiguration. Surface it loudly at boot: in AUTH_MODE=local a
  // wildcard origin defeats the entire same-origin cookie posture, so it is an ERROR-level log; in
  // other modes it is a WARNING. We do NOT refuse to boot (the wildcard is already neutralized), but
  // the operator is told their WEB_ORIGIN is wrong.
  if (webOriginHasWildcard()) {
    const msg =
      'WEB_ORIGIN contains a literal "*" wildcard origin. It has been DROPPED from the CORS / ' +
      "same-origin allowlist (a wildcard is incompatible with credentialed requests and defeats " +
      "the local-mode same-origin CSRF gate). Set WEB_ORIGIN to the explicit SPA origin(s).";
    if (resolveAuthMode() === "local") {
      app.log.error({ webOrigin: process.env["WEB_ORIGIN"] }, msg);
    } else {
      app.log.warn({ webOrigin: process.env["WEB_ORIGIN"] }, msg);
    }
  }

  app.register(cors, {
    origin: webOrigins(),
    credentials: true,
  });

  // F1: @fastify/cookie powers the __session cookie set/clear in the auth routes.
  app.register(cookie);

  // M4 (MCP): rate-limit the MCP + OAuth AS surface (allow-lists every other path).
  // Registered before the auth hook so it gates before auth work.
  registerMcpRateLimit(app);

  // F1: the onRequest auth hook enforces authRequired per route (default true). It runs BEFORE
  // any route handler, resolves { userId, workspaceId } from the verified Firebase token, and
  // wraps the request continuation in the tenant ALS context. authRequired:false routes
  // (/health, /auth/*) short-circuit it. Registered before the routes so it applies to them.
  app.addHook("onRequest", createAuthHook(prisma));

  // Billing enforcement: the cloud Stripe entitlement gate and the self-host
  // license write gate are the two enforcement points, MUTUALLY EXCLUSIVE by
  // deployment mode (at most one is ever registered, so there is no double-gate).
  // Both run AFTER the auth hook so they observe the resolved request / tenant ALS
  // context. The MCP bank-access endpoint keeps its OWN entitlement check inside
  // its handler regardless of which hook is registered here.
  if (resolveDeploymentMode() === "selfhost") {
    // CON-34 PR3 (CON-50): the self-host license WRITE gate. It blocks NEW
    // connection-create writes (POST /connections/*) in a degraded/unlicensed/
    // over-limit instance while leaving ALL reads ungated, and surfaces the
    // evaluated decision on request.licenseWrite. In an OSS/eval self-host build
    // with no bundled issuer keys the gate self-detects as dormant (allows), so a
    // fresh `make selfhost` box is never bricked.
    app.addHook("onRequest", createLicenseGuardHook(prisma));
  } else {
    // Cloud: the Stripe entitlement HARD gate. It 403s every core route for a
    // workspace that is not entitled (no active/trialing subscription), while
    // leaving the paths an unpaid/brand-new workspace needs OPEN (/billing/*,
    // /auth/*, /oauth/*, /mcp, /health) so the owner can actually sign in and pay.
    // It is governed by the BILLING_ENABLED kill-switch (entitlement.ts): with the
    // switch OFF (the default), isWorkspaceEntitled returns true for everyone, so
    // the hook is a no-op and the product stays open. Set BILLING_ENABLED=true (with
    // STRIPE_* configured) to turn the paywall on. The web app pairs this with its
    // own RequireSubscription guard (apps/web) so an unentitled user is routed to
    // /billing rather than bounced off the app by API 403s.
    app.addHook("onRequest", createEntitlementHook(prisma));
  }

  // Session establish/clear routes (authRequired:false). Registered directly (they need raw
  // reply access for cookies), not via the typed defineRoute adapter.
  registerAuthRoutes(app, prisma);

  // GET /config: the unauthenticated runtime-config endpoint (authMode / publicBaseUrl /
  // inferenceMode). The SPA reads it at load so auth mode is a runtime fact, not a build-time
  // VITE_*. No secrets in the body. authRequired:false.
  registerConfigRoute(app);

  // S2 self-host: the hardened first-admin bootstrap surface (POST /bootstrap/setup,
  // GET /bootstrap/status). authRequired:false; gated on the one-time setup token + a tamper-evident
  // "operator exists" latch (410 once configured). Returns 404 outside AUTH_MODE=local.
  registerBootstrapRoutes(app, prisma);

  // S7 self-host (TASK-20): the operator-only setup inference endpoints the first-run wizard's
  // inference step consumes. GET /setup/inference/models reports the configured mode + required
  // Ollama model status (present/missing/pulling); POST /setup/inference/models/pull triggers an
  // `ollama pull` for a missing required model with in-memory progress. authRequired:true; mode is
  // resolved via the canonical strict resolver and the hosted path never pings the ConnectAI gateway
  // (S3 guard).
  registerSetupInferenceRoutes(app);

  // Public lead-capture route. authRequired:false; no workspace context needed.
  registerToolRequestRoutes(app, prisma);

  // F4: OAuth authorize + callback routes (authRequired:true). Registered directly (they need raw
  // reply access for the oauth_state cookie + redirects), not via the typed defineRoute adapter.
  registerOAuthRoutes(app, prisma);

  // M1 (MCP bank-access): the remote MCP endpoint (POST /mcp over Streamable HTTP,
  // read-only). Registered directly (raw req/res for the MCP transport), not via
  // the typed adapter. authRequired:false so the Firebase auth hook short-circuits;
  // the MCP endpoint does its OWN auth (M1: the dev bearer; M2: an OAuth-minted
  // JWT). Allowlisted in the entitlement hook (OPEN_PREFIXES) the same way /oauth
  // is; entitlement is re-applied inside the MCP handler in M4.
  registerMcpRoutes(app, prisma);

  // M2 (MCP OAuth AS): discovery (.well-known) + register/authorize/token, gated by
  // the MCP_OAUTH_ENABLED kill-switch (ships dark). Raw routes, authRequired:false;
  // /.well-known is allowlisted in the entitlement hook.
  registerMcpOAuthRoutes(app, prisma);

  // M5: consent management (list + revoke the workspace's connected agents).
  // Firebase-authed app routes (authRequired:true), not the MCP-protocol surface.
  registerConnectedAgentsRoutes(app, prisma);

  // M6: Personal Access Token management (the non-OAuth auth fallback).
  registerAccessTokenRoutes(app, prisma);

  // Billing: the Stripe webhook receiver (authRequired:false). Registered directly
  // in its own encapsulated child plugin so it gets a raw-buffer body parser for
  // signature verification without disturbing the global JSON parser.
  registerBillingWebhook(app, prisma);

  registerControllers(app, [
    createHealthRoutes(prisma),
    createWorkspaceRoutes(prisma),
    // stage/queryable-demo: the authed /query endpoint. Binds workspaceId from
    // request.auth (SR-1, never the body) and dispatches answer_question through
    // the tool-bus binding under the ALS context.
    createQueryRoutes(),
    // Persisted Brain chats. Reuses the query router for answer generation and
    // stores workspace-scoped transcript snapshots for the chat UI.
    createChatsRoutes(prisma),
    // F7: the approval-gate decision endpoint, driving the F5 act path once.
    // The act port routes PER ACT (gmail-live): a workspace with a REAL connected
    // Gmail (a non-placeholder refresh token in the vault) drives a REAL send;
    // a workspace with only the demo placeholder credential uses the dry-run stub
    // when COBRAIN_DEV_STUB_ACT=1. In production the stub never arms, so this is
    // always the live connector act port.
    createProposalsRoutes(prisma, resolveRealOrStubActPort(prisma)),
    // M5a: the read-only connection-status surface (provider + status only,
    // no mailbox / display name). M5b deepens it with lastSyncedAt + freshness.
    // Session-scoped via the ALS tenant context.
    createConnectionsRoutes(prisma),
    // M5b: the take-action feed read surface over the M4 read-only Insight rows
    // (GET /insights), the UI dismissal flag (POST /insights/:id/dismiss), and
    // the founder-triggered draft-from-insight affordance (POST
    // /insights/:id/draft) that creates a PENDING proposal the founder approves.
    createInsightsRoutes(prisma),
    // M5b: the brain-view read surface (entities / entity detail via the M2
    // get_entity tool body / summaries). Derived-only, session-scoped.
    createBrainRoutes(prisma),
    // M10 (AC-5 / AC-7): the policy/preference learning thread surface. GET
    // /policies (the confirmation queue + confirmed list) + POST
    // /policies/:id/decision (confirm/edit/reject a derived draft -> authoritative
    // version, which is what lookup_policy then answers). Session-scoped; mirrored
    // by the decide_policy tool-bus path (agent parity).
    createPoliciesRoutes(prisma),
    // CON-34 self-host license (PR2): GET /license (state/banner/limits-vs-usage) +
    // POST /license/import (verify a signed offline license against the bundled trust
    // bundle, persist). Control-plane only; armed in selfhost mode, dormant in cloud.
    createLicenseRoutes(prisma),
    // Billing: checkout / portal / status. authRequired:true; allowlisted by the
    // entitlement gate so an unentitled workspace can still reach them to pay.
    createBillingRoutes(prisma),
  ]);

  return app;
}

// rel-0: graceful shutdown. Close Fastify (stop accepting/drain in-flight) then disconnect
// Prisma, then exit 0. Couples Fastify and Prisma teardown so neither leaks.
function registerShutdown(app: FastifyInstance): void {
  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info(`Received ${signal}, shutting down gracefully...`);
    try {
      await app.close();
      await defaultPrisma.$disconnect();
      app.log.info("Shutdown complete (Fastify closed, Prisma disconnected).");
      process.exit(0);
    } catch (err) {
      app.log.error(err, "Error during graceful shutdown");
      process.exit(1);
    }
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

async function start(): Promise<void> {
  // rel-1: build inside the guarded path so a registration-time throw (e.g. a route that
  // declares an unenforced RouteOption) is caught and surfaced rather than crashing opaquely.
  const app = buildServer();
  const port = Number(process.env["API_PORT"] ?? 4000);

  registerShutdown(app);

  // rel-2: fail fast on a missing/invalid DATABASE_URL. Connecting before listen turns a
  // misconfigured DB into a clear boot-time error + non-zero exit, instead of a late opaque
  // 500 on the first query. /health stays DB-free, so it remains a pure liveness check.
  try {
    await defaultPrisma.$connect();
  } catch (err) {
    app.log.error(
      err,
      "Failed to connect to the database. Check DATABASE_URL is set and valid.",
    );
    await app.close().catch(() => undefined);
    process.exit(1);
  }

  // ADR-5: on an unconfigured local self-host instance, emit the one-time setup token to stdout at
  // boot so the operator can copy it from `docker logs` (no operator exists yet to call the lazy
  // path). Best-effort: a token-resolution failure here must not block listen (the lazy path on
  // POST /bootstrap/setup still resolves it), so it is logged and swallowed.
  try {
    await emitSetupTokenAtBootIfUnconfigured();
  } catch (err) {
    app.log.warn(
      { err },
      "Could not emit the self-host setup token at boot; it will be resolved on first /bootstrap/setup.",
    );
  }

  await app.listen({ port, host: "0.0.0.0" });
}

// Only bootstrap (install global crash handlers + listen) when this module is the process
// entrypoint. Importing buildServer for tests (e.g. the cross-workspace integration suite)
// must NOT auto-start a listener or install process-exit handlers.
function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === new URL(`file://${entry}`).href;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  // rel-1: crash loudly and non-zero on programmer errors rather than limping along.
  process.on("unhandledRejection", (reason) => {
    console.error("Unhandled promise rejection:", reason);
    process.exit(1);
  });
  process.on("uncaughtException", (err) => {
    console.error("Uncaught exception:", err);
    process.exit(1);
  });

  // rel-1: guard the whole bootstrap so any thrown error is logged and exits non-zero.
  start().catch((err) => {
    console.error("Failed to start ConnectAI API:", err);
    process.exit(1);
  });
}
