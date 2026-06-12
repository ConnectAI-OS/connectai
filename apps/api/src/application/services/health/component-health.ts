// S4 (TASK-4): the component-level health aggregator. REQ-U2 / REQ-S2 / REQ-W3; AC-4.
//
// This is the OPERATOR readiness surface that backs GET /health/components. It is
// DISTINCT from the GET /health liveness stub (which stays DB-free and cheap). Here we
// report a discrete, named state per core dependency so the S8/S10 console dashboard can
// render "database ok / vault down: <cause>" at a glance instead of bisecting logs.
//
// Design guarantees (all five matter for AC-4):
//   - CHEAP: every check is a single cheap probe (SELECT 1, one aggregate over
//     _prisma_migrations, a vault reachability read, a no-token HTTP ping, a per-workspace
//     status count). No table scans, no token spend, no live provider probe in the request
//     path (the live connector probe stays in the scheduled runConnectionHealthPass).
//   - NON-BLOCKING + TIMEOUT-BOUNDED: runCheck races each probe against a short timeout so a
//     hung dependency degrades to `down: timeout ...` rather than hanging the request.
//   - FAULT-ISOLATED: runCheck catches ANY throw per component and converts it to
//     `{ status: "down", detail: <named cause> }`. One component failing NEVER fails the
//     endpoint (the route still returns 200 with that component down and the others intact).
//   - SELF-HOST GUARD RESPECTED: the inference probe never calls ConnectAI's hosted gateway
//     (the hosted/cloud path is reported by mode only, with no outbound ping).
//
// PRIVACY: the vault probe branches on reachable-vs-not and NEVER returns or logs a secret
// value. The connectors probe reports only non-PII counts (no provider labels, no mailbox).
//
// No em dashes (CLAUDE.md).

import { readSecret as vaultReadSecret } from "@connectai/vault";
import type { PrismaClient } from "@connectai/database";
import { listShippedMigrationNames } from "@connectai/database/migration-names.js";
// CANONICAL inference resolver (cor-2 / cor-6). The probe imports the SAME strict
// resolveInferenceMode the dispatchers (models.ts resolveDefaultModel /
// resolveDefaultEmbeddingModel) route on, instead of duplicating a normalized
// (trim/lowercase) mirror that diverged: the old mirror treated "OLLAMA" as local
// while the strict dispatcher routes it to the GATEWAY (which fail-closes in
// self-host). Importing the resolver makes the reported mode provably equal to
// what the brain actually does. This is imported from the "@connectai/inference/
// deployment.js" SUBPATH, the SDK-free leaf, so this cheap health probe does NOT
// drag the AI SDK / gateway module graph into the request path.
import { resolveInferenceMode } from "@connectai/inference/deployment.js";

const OLLAMA_BASE_URL_DEFAULT = "http://localhost:11434";
// Env-var NAMES (plain strings, not the SDK). The values are read by the BYO provider
// in packages/inference/src/byo.ts; the probe reads the SAME names to ping honestly.
const BYO_INFERENCE_BASE_URL_ENV = "BYO_INFERENCE_BASE_URL";
const BYO_INFERENCE_API_KEY_ENV = "BYO_INFERENCE_API_KEY";

/** Budget (ms) for a single inference reachability ping, kept below the per-check timeout. */
const DEFAULT_INFERENCE_FETCH_TIMEOUT_MS = 1500;

// -- Wire types -------------------------------------------------------------

export type ComponentStatus = "ok" | "degraded" | "down";
export type ComponentName = "database" | "migrations" | "vault" | "inference" | "connectors";

export interface ComponentHealth {
  component: ComponentName;
  status: ComponentStatus;
  /** Plain-language named cause / state. Always present (an "ok ..." string when healthy). */
  detail: string;
  latencyMs?: number;
}

export interface ComponentsHealth {
  status: ComponentStatus;
  checkedAt: string;
  components: ComponentHealth[];
}

// -- Probe result shapes ----------------------------------------------------

export interface MigrationsProbeResult {
  /**
   * Count of FAILED / interrupted applies: rows with started_at set but
   * finished_at NULL (a crash mid-apply), or rolled_back_at set. This is MORE
   * severe than "pending", not less (cor-1): a half-applied migration is a
   * corrupt-schema risk, so it maps to DOWN.
   */
  failed: number;
  /** The names of the failed/interrupted migrations (for the named cause). */
  failedNames: string[];
  /**
   * Migrations SHIPPED in the image but NOT YET applied (a new migration file
   * deployed but never run). A row-count-only check is blind to these because an
   * unapplied migration has NO _prisma_migrations row at all (cor-1). This is the
   * most common drift; it maps to DOWN.
   */
  notApplied: string[];
}

export type InferenceMode = "local" | "byo" | "hosted";

export interface InferenceProbeResult {
  mode: InferenceMode;
  reachable: boolean;
  /** A named cause when not reachable (or a mode note). */
  detail?: string;
}

export interface ConnectorsProbeResult {
  ready: number;
  pending: number;
  actionRequired: number;
  notConnected: number;
  total: number;
}

/**
 * The injectable probe set. Each probe is the cheap dependency touch for one component;
 * collectComponentHealth wraps them in runCheck (timeout + fault isolation) and maps the
 * raw result to a ComponentHealth verdict. A probe signals "down" by THROWING (the named
 * cause becomes the detail) except inference, which reports reachability in its result so
 * it can carry the configured mode either way.
 */
export interface ComponentHealthProbes {
  database: () => Promise<void>;
  migrations: () => Promise<MigrationsProbeResult>;
  vault: () => Promise<void>;
  inference: () => Promise<InferenceProbeResult>;
  connectors: () => Promise<ConnectorsProbeResult>;
}

export interface CollectOptions {
  /** Per-check timeout budget (ms). A hung probe past this is reported `down: timeout`. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 2000;
/**
 * Margin (ms) subtracted from the per-check timeout to get the inference fetch budget,
 * so the fetch's own AbortSignal fires first (a clean "unreachable" cause) before the
 * outer runCheck timeout fires (a coarser "timeout" cause). cor-3.
 */
const INFERENCE_FETCH_TIMEOUT_MARGIN_MS = 250;

// -- Timeout + fault-isolation wrapper --------------------------------------

interface CheckOutcome<T> {
  value?: T;
  error?: Error;
  timedOut?: boolean;
  latencyMs: number;
}

/**
 * Race one probe against a timeout, catching any throw. NEVER rejects: a thrown probe
 * resolves to { error }, a hung probe (past timeoutMs) resolves to { timedOut }. This is
 * what makes the aggregator fault-isolated and non-blocking.
 */
async function runCheck<T>(fn: () => Promise<T>, timeoutMs: number): Promise<CheckOutcome<T>> {
  const start = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<CheckOutcome<T>>((resolve) => {
    timer = setTimeout(
      () => resolve({ timedOut: true, latencyMs: Date.now() - start }),
      timeoutMs,
    );
  });
  const work = (async (): Promise<CheckOutcome<T>> => {
    try {
      const value = await fn();
      return { value, latencyMs: Date.now() - start };
    } catch (cause) {
      return {
        error: cause instanceof Error ? cause : new Error(String(cause)),
        latencyMs: Date.now() - start,
      };
    }
  })();
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function errorDetail(prefix: string, outcome: CheckOutcome<unknown>, timeoutMs: number): string {
  if (outcome.timedOut) return `${prefix}: timeout after ${timeoutMs}ms`;
  const msg = outcome.error?.message ?? "unknown error";
  return `${prefix}: ${msg}`;
}

// -- Per-component verdict mapping ------------------------------------------

function mapDatabase(o: CheckOutcome<void>, timeoutMs: number): ComponentHealth {
  if (o.timedOut || o.error) {
    return {
      component: "database",
      status: "down",
      detail: errorDetail("database unreachable", o, timeoutMs),
      latencyMs: o.latencyMs,
    };
  }
  return { component: "database", status: "ok", detail: "database reachable", latencyMs: o.latencyMs };
}

function mapMigrations(o: CheckOutcome<MigrationsProbeResult>, timeoutMs: number): ComponentHealth {
  if (o.timedOut || o.error) {
    return {
      component: "migrations",
      status: "down",
      detail: errorDetail("migration state unreadable", o, timeoutMs),
      latencyMs: o.latencyMs,
    };
  }
  const { failed, failedNames, notApplied } = o.value!;
  // A failed / interrupted apply (started, never finished, or rolled back) is the
  // MOST severe state: the schema may be half-applied. DOWN, naming the migrations.
  if (failed > 0) {
    const named = failedNames.length > 0 ? `: ${failedNames.join(", ")}` : "";
    return {
      component: "migrations",
      status: "down",
      detail: `${failed} migration(s) failed mid-apply or were rolled back${named}`,
      latencyMs: o.latencyMs,
    };
  }
  // Shipped-but-not-applied drift: a new migration in the image that was never
  // run against this database. The app code expects the newer schema, so this is
  // DOWN (not merely degraded), and it names the missing migrations.
  if (notApplied.length > 0) {
    return {
      component: "migrations",
      status: "down",
      detail: `${notApplied.length} migration(s) not applied: ${notApplied.join(", ")}`,
      latencyMs: o.latencyMs,
    };
  }
  return { component: "migrations", status: "ok", detail: "migrations up to date", latencyMs: o.latencyMs };
}

function mapVault(o: CheckOutcome<void>, timeoutMs: number): ComponentHealth {
  if (o.timedOut || o.error) {
    return {
      component: "vault",
      status: "down",
      detail: errorDetail("vault unreachable", o, timeoutMs),
      latencyMs: o.latencyMs,
    };
  }
  return { component: "vault", status: "ok", detail: "vault reachable", latencyMs: o.latencyMs };
}

function mapInference(o: CheckOutcome<InferenceProbeResult>, timeoutMs: number): ComponentHealth {
  if (o.timedOut || o.error) {
    return {
      component: "inference",
      status: "down",
      detail: errorDetail("inference probe failed", o, timeoutMs),
      latencyMs: o.latencyMs,
    };
  }
  const { mode, reachable, detail } = o.value!;
  if (!reachable) {
    return {
      component: "inference",
      status: "down",
      detail: detail ?? `inference provider (${mode}) is not responding`,
      latencyMs: o.latencyMs,
    };
  }
  return {
    component: "inference",
    status: "ok",
    detail: detail ?? `inference provider (${mode}) is responding`,
    latencyMs: o.latencyMs,
  };
}

function mapConnectors(o: CheckOutcome<ConnectorsProbeResult>, timeoutMs: number): ComponentHealth {
  if (o.timedOut || o.error) {
    return {
      component: "connectors",
      status: "down",
      detail: errorDetail("connector state unreadable", o, timeoutMs),
      latencyMs: o.latencyMs,
    };
  }
  const { ready, pending, actionRequired, notConnected, total } = o.value!;
  if (total === 0) {
    return { component: "connectors", status: "ok", detail: "no connectors configured", latencyMs: o.latencyMs };
  }
  // cor-5: the ratio denominator is CONFIGURED-AND-ATTEMPTED connectors, NOT the
  // raw total. NOT_CONNECTED rows (a catalog entry the operator never connected)
  // are not a fault and would inflate the denominator into a misleading "1/3 ready".
  // We count them separately and name them, so "1/1 ready (2 not connected)" reads
  // honestly instead of "1/3".
  const attempted = ready + pending + actionRequired;
  const notConnectedNote = notConnected > 0 ? ` (${notConnected} not connected)` : "";
  const attention = actionRequired + pending;
  if (attention > 0) {
    const parts: string[] = [];
    if (actionRequired > 0) parts.push(`${actionRequired} need action required (reconnect)`);
    if (pending > 0) parts.push(`${pending} pending`);
    return {
      component: "connectors",
      status: "degraded",
      detail: `${ready}/${attempted} connectors ready${notConnectedNote}; ${parts.join(", ")}`,
      latencyMs: o.latencyMs,
    };
  }
  // No attempted connectors at all (only NOT_CONNECTED rows): nothing is configured-
  // and-attempted, so report the not-connected count plainly rather than "0/0".
  if (attempted === 0) {
    return {
      component: "connectors",
      status: "ok",
      detail: `no connectors connected (${notConnected} available, not connected)`,
      latencyMs: o.latencyMs,
    };
  }
  return {
    component: "connectors",
    status: "ok",
    detail: `${ready}/${attempted} connectors ready${notConnectedNote}`,
    latencyMs: o.latencyMs,
  };
}

// -- Overall verdict --------------------------------------------------------

function worst(components: ComponentHealth[]): ComponentStatus {
  if (components.some((c) => c.status === "down")) return "down";
  if (components.some((c) => c.status === "degraded")) return "degraded";
  return "ok";
}

/**
 * Run every component check (timeout-bounded + fault-isolated) and assemble the report.
 * Checks run in parallel so the endpoint latency is ~the slowest single check, not the sum.
 */
export async function collectComponentHealth(
  probes: ComponentHealthProbes,
  options: CollectOptions = {},
): Promise<ComponentsHealth> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const [db, mig, vault, inf, conn] = await Promise.all([
    runCheck(probes.database, timeoutMs),
    runCheck(probes.migrations, timeoutMs),
    runCheck(probes.vault, timeoutMs),
    runCheck(probes.inference, timeoutMs),
    runCheck(probes.connectors, timeoutMs),
  ]);

  const components: ComponentHealth[] = [
    mapDatabase(db, timeoutMs),
    mapMigrations(mig, timeoutMs),
    mapVault(vault, timeoutMs),
    mapInference(inf, timeoutMs),
    mapConnectors(conn, timeoutMs),
  ];

  return {
    status: worst(components),
    checkedAt: new Date().toISOString(),
    components,
  };
}

// -- The real (production) probe builders -----------------------------------
//
// Each is exported for unit testing and consumes injected seams (a fetch, a readSecret, a
// raw-query runner) so the suite never touches a live dependency.

const VAULT_HEALTH_PROBE_KEY = "cobrain_health_probe";

/**
 * True when an error denotes "the secret does not exist" (vault REACHABLE but the
 * probe key was never written) as opposed to a transport / auth failure (vault DOWN).
 *
 * cor-4: the original check matched ONLY the local store's "Secret not found"
 * message. Production Infisical surfaces a not-found differently (an HTTP 404, or a
 * structured error name / statusCode), so a healthy-but-empty Infisical could be
 * mislabeled permanently DOWN (the probe key is never written, so every read is a
 * not-found). We now discriminate on a STRUCTURED signal (status / statusCode 404, a
 * NotFound-ish error name / code) IN ADDITION to the /not found/i message, so a
 * healthy-but-empty vault of either shape reads as ok.
 */
function isSecretNotFound(cause: unknown): boolean {
  if (typeof cause !== "object" || cause === null) {
    return /not found/i.test(String(cause));
  }
  const e = cause as {
    message?: unknown;
    name?: unknown;
    code?: unknown;
    status?: unknown;
    statusCode?: unknown;
    response?: { status?: unknown };
  };
  // Structured 404 (Infisical / HTTP-shaped clients).
  const status = e.status ?? e.statusCode ?? e.response?.status;
  if (status === 404) return true;
  // Structured error name / code (e.g. "NotFoundError", "SecretNotFound", "NOT_FOUND").
  const nameOrCode = `${String(e.name ?? "")} ${String(e.code ?? "")}`;
  if (/not[\s_-]?found/i.test(nameOrCode)) return true;
  // Message fallback (the local store's "Secret not found").
  if (typeof e.message === "string" && /not found/i.test(e.message)) return true;
  return false;
}

/**
 * Vault reachability: attempt to read a fixed health-probe key. A not-found answer
 * (the probe key is never written, see isSecretNotFound) means the vault is REACHABLE
 * but empty (ok). Any other error (transport / connection / auth) propagates so the
 * component flips to down. NEVER returns the secret value.
 */
export async function probeVault(deps: {
  readSecret?: (key: string) => Promise<string>;
}): Promise<void> {
  const read = deps.readSecret ?? vaultReadSecret;
  try {
    await read(VAULT_HEALTH_PROBE_KEY);
  } catch (cause) {
    // not-found == reachable-but-empty == ok (structured 404 / NotFound name / message).
    if (isSecretNotFound(cause)) return;
    throw cause;
  }
}

/**
 * True when a baseURL host is a loopback address. Mirrors byo.ts isLoopbackHost so
 * the probe applies the SAME https-or-loopback expectation the BYO provider enforces
 * at construction (test-4): a plaintext http endpoint is tolerated only for loopback.
 */
function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase();
  return (
    h === "localhost" ||
    h === "127.0.0.1" ||
    h === "[::1]" ||
    h === "::1" ||
    h.endsWith(".localhost")
  );
}

/**
 * Inference reachability per the configured provider, BEST-EFFORT and token-free:
 *   - local (ollama): GET <OLLAMA_BASE_URL>/api/tags (cheap list);
 *   - byo: GET <BYO_INFERENCE_BASE_URL>/models (cheap list, WITH the operator's bearer
 *     key so an auth-requiring endpoint does not false-alarm, and a https-or-loopback
 *     expectation mirroring byo.ts);
 *   - hosted (cloud gateway): report mode only, NO outbound ping (never call the gateway;
 *     in self-host mode the gateway is structurally forbidden anyway).
 *
 * The mode is resolved via the CANONICAL resolveInferenceMode (cor-2 / cor-6), the same
 * strict resolver dispatch routes on, so the reported mode never diverges from what the
 * brain actually does (e.g. "OLLAMA" resolves to hosted here AND in dispatch, not local).
 *
 * Reachability is carried in the result (not thrown) so the configured mode is always
 * reported. resolveInferenceMode THROWS on a bad COBRAIN_DEPLOYMENT_MODE, which runCheck
 * catches and maps to a named-cause down (fail-closed, test-2).
 *
 * The fetch is AbortSignal-bounded (cor-3) so a connected-but-hung endpoint is aborted
 * (no socket leak) rather than hanging until the outer runCheck timeout.
 */
export async function probeInference(deps: {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<InferenceProbeResult> {
  const fetchFn = deps.fetchFn ?? fetch;
  // CANONICAL strict resolver (NOT a normalized mirror). Throws on a bad deployment
  // mode (fail-closed), which the caller's runCheck turns into a named-cause down.
  const mode = resolveInferenceMode();

  // hosted/cloud: the gateway path. Never pinged (no token spend; self-host forbids it).
  if (mode === "hosted") {
    return { mode, reachable: true, detail: "hosted (ConnectAI gateway); not pinged" };
  }

  const base =
    mode === "byo"
      ? (process.env[BYO_INFERENCE_BASE_URL_ENV] ?? "").trim()
      : (process.env["OLLAMA_BASE_URL"] ?? OLLAMA_BASE_URL_DEFAULT).trim();

  if (!base) {
    return {
      mode,
      reachable: false,
      detail:
        mode === "byo"
          ? `${BYO_INFERENCE_BASE_URL_ENV} is not configured`
          : "Ollama base URL is not configured",
    };
  }

  // test-4: BYO probe applies the same https-or-loopback expectation byo.ts enforces.
  // A non-https, non-loopback base would send the (governed-raw-bearing) real call
  // cleartext, so report it as a clear cause rather than silently pinging.
  if (mode === "byo") {
    let parsed: URL | undefined;
    try {
      parsed = new URL(base);
    } catch {
      return {
        mode,
        reachable: false,
        detail: `${BYO_INFERENCE_BASE_URL_ENV} is not a valid URL (${base})`,
      };
    }
    if (parsed.protocol !== "https:" && !isLoopbackHost(parsed.hostname)) {
      return {
        mode,
        reachable: false,
        detail: `${BYO_INFERENCE_BASE_URL_ENV} must use https (got ${parsed.protocol}); refusing to probe a cleartext non-loopback endpoint`,
      };
    }
  }

  // test-4: send the operator's BYO key as a bearer so an auth-requiring endpoint
  // does not 401 and false-alarm. Ollama needs no auth.
  const headers: Record<string, string> = {};
  if (mode === "byo") {
    const apiKey = (process.env[BYO_INFERENCE_API_KEY_ENV] ?? "").trim();
    if (apiKey) headers["authorization"] = `Bearer ${apiKey}`;
  }

  const path = mode === "byo" ? "/models" : "/api/tags";
  const url = `${base.replace(/\/$/, "")}${path}`;
  // cor-3: bound the fetch so a connected-but-hung endpoint is aborted (no socket
  // leak), with a budget kept below the outer per-check timeout.
  const signal = AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_INFERENCE_FETCH_TIMEOUT_MS);
  try {
    const res = await fetchFn(url, { method: "GET", headers, signal });
    if (!res.ok) {
      return { mode, reachable: false, detail: `${mode} inference returned HTTP ${res.status} from ${base}` };
    }
    return { mode, reachable: true, detail: `${mode} inference responding at ${base}` };
  } catch (cause) {
    const msg = cause instanceof Error ? cause.message : String(cause);
    return { mode, reachable: false, detail: `${mode} inference unreachable at ${base}: ${msg}` };
  }
}

/** One applied-migration row from _prisma_migrations (the columns the probe reads). */
export interface PrismaMigrationRow {
  migration_name: string;
  started_at: Date | string | null;
  finished_at: Date | string | null;
  rolled_back_at: Date | string | null;
}

/**
 * Migration state, with the Prisma states correctly classified (cor-1):
 *
 *   - FAILED / interrupted apply: a row with started_at set, finished_at NULL,
 *     rolled_back_at NULL. This is NOT "pending" (a benign not-yet-run state); it is
 *     an apply that crashed mid-flight, leaving a possibly half-applied schema. The
 *     original probe mislabeled this as a degraded "pending" (less severe). It is
 *     MORE severe: it maps to DOWN.
 *   - ROLLED BACK: rolled_back_at set -> also a failed state, DOWN.
 *   - NOT-YET-APPLIED drift: a migration directory SHIPPED in the image whose name has
 *     NO _prisma_migrations row at all. The original probe was BLIND to this (it only
 *     counted rows), so the most common drift (a new migration deployed but never run)
 *     reported "ok". We compare the shipped directory names against the applied
 *     migration_name rows; any shipped-but-not-applied is DOWN, named.
 *
 * Two cheap reads: one SELECT over _prisma_migrations (the row states) and one
 * directory listing of the shipped migrations (a leaf fs read, injected). A missing
 * _prisma_migrations table (never migrated) throws (the relation does not exist),
 * which the mapper turns into a down verdict.
 */
export async function probeMigrations(deps: {
  queryRaw: (sql: string) => Promise<PrismaMigrationRow[]>;
  /** Shipped migration directory names (defaults to the @connectai/database leaf reader). */
  shippedMigrations?: () => string[];
}): Promise<MigrationsProbeResult> {
  const listShipped = deps.shippedMigrations ?? listShippedMigrationNames;
  const rows = await deps.queryRaw(
    `SELECT migration_name, started_at, finished_at, rolled_back_at FROM _prisma_migrations`,
  );

  const appliedOk = new Set<string>();
  const failedNames: string[] = [];
  for (const r of rows) {
    if (r.rolled_back_at !== null) {
      failedNames.push(r.migration_name);
      continue;
    }
    if (r.finished_at === null) {
      // started but never finished and not rolled back = a crashed / interrupted apply.
      failedNames.push(r.migration_name);
      continue;
    }
    appliedOk.add(r.migration_name);
  }

  // Not-yet-applied drift: shipped dirs with no successfully-applied row. A name that
  // is in failedNames is reported as failed (more severe), not also as not-applied.
  const failedSet = new Set(failedNames);
  const notApplied = listShipped().filter(
    (name) => !appliedOk.has(name) && !failedSet.has(name),
  );

  return { failed: failedNames.length, failedNames, notApplied };
}

/**
 * Connector state: cheap per-workspace status counts over ProviderConnection (the durable
 * lifecycle status the scheduled health-pass job writes). NO live provider probe in the
 * request path. Non-PII (counts only). Scoped to the authed operator's workspace.
 */
export async function probeConnectors(deps: {
  prisma: PrismaClient;
  workspaceId: string;
}): Promise<ConnectorsProbeResult> {
  const grouped = await deps.prisma.providerConnection.groupBy({
    by: ["status"],
    where: { workspaceId: deps.workspaceId },
    _count: { _all: true },
  });
  const counts: ConnectorsProbeResult = {
    ready: 0,
    pending: 0,
    actionRequired: 0,
    notConnected: 0,
    total: 0,
  };
  for (const g of grouped) {
    const n = g._count._all;
    counts.total += n;
    switch (g.status) {
      case "READY":
        counts.ready += n;
        break;
      case "PENDING":
        counts.pending += n;
        break;
      case "ACTION_REQUIRED":
        counts.actionRequired += n;
        break;
      case "NOT_CONNECTED":
        counts.notConnected += n;
        break;
      default:
        break;
    }
  }
  return counts;
}

/**
 * Build the production probe set bound to the injected prisma client + the authed
 * operator's workspace. The aggregator wraps each in runCheck.
 */
export function buildComponentHealthProbes(deps: {
  prisma: PrismaClient;
  workspaceId: string;
  /** The per-check timeout the aggregator will use; the inference fetch budget is derived from it. */
  timeoutMs?: number;
}): ComponentHealthProbes {
  return {
    database: async () => {
      await deps.prisma.$queryRaw`SELECT 1`;
    },
    migrations: () =>
      probeMigrations({
        queryRaw: (sql) => deps.prisma.$queryRawUnsafe<PrismaMigrationRow[]>(sql),
      }),
    vault: () => probeVault({}),
    // cor-3: hand the inference probe a fetch budget below the per-check timeout so a
    // hung-but-connected endpoint is aborted (no socket leak) before runCheck times out.
    inference: () =>
      probeInference({
        timeoutMs: Math.max(
          250,
          (deps.timeoutMs ?? DEFAULT_TIMEOUT_MS) - INFERENCE_FETCH_TIMEOUT_MARGIN_MS,
        ),
      }),
    connectors: () => probeConnectors({ prisma: deps.prisma, workspaceId: deps.workspaceId }),
  };
}
