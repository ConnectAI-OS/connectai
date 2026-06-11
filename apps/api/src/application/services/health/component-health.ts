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

// The inference deployment/provider config facts (env-var names + the local Ollama default)
// are inlined here rather than imported from the @connectai/inference barrel. The barrel
// re-exports through the model-call chokepoint (which pulls in the AI SDK + gateway graph),
// and dragging that whole module graph into a cheap health probe is both unnecessary and a
// boot-cost / test-isolation hazard. These are plain string/URL constants that mirror
// packages/inference/src/deployment.ts + dispatch-llm.ts exactly; the health probe reads the
// SAME env vars the inference chokepoint reads, so the reported mode never diverges. The
// self-host guard is respected the same way: the hosted gateway is reported by mode only and
// NEVER pinged (no outbound call to ConnectAI's gateway).
const COBRAIN_DEPLOYMENT_MODE_ENV = "COBRAIN_DEPLOYMENT_MODE";
const COBRAIN_INFERENCE_PROVIDER_ENV = "COBRAIN_INFERENCE_PROVIDER";
const BYO_INFERENCE_BASE_URL_ENV = "BYO_INFERENCE_BASE_URL";
const OLLAMA_BASE_URL_DEFAULT = "http://localhost:11434";

/**
 * Mirror of @connectai/inference resolveDeploymentMode: fail-closed on a bad
 * COBRAIN_DEPLOYMENT_MODE value (a typo must surface loudly, never silently default to
 * cloud and re-open the billed gateway). Kept local to avoid the heavy barrel import.
 */
function resolveDeploymentMode(): "cloud" | "selfhost" {
  const raw = (process.env[COBRAIN_DEPLOYMENT_MODE_ENV] ?? "").trim().toLowerCase();
  if (raw === "") return "cloud";
  if (raw === "cloud") return "cloud";
  if (raw === "selfhost" || raw === "self-host") return "selfhost";
  throw new Error(
    `${COBRAIN_DEPLOYMENT_MODE_ENV} has an unrecognized value ${JSON.stringify(
      process.env[COBRAIN_DEPLOYMENT_MODE_ENV],
    )}; expected "cloud" (default) or "selfhost".`,
  );
}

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
  pending: number;
  failed: number;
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
  const { pending, failed } = o.value!;
  if (failed > 0) {
    return {
      component: "migrations",
      status: "down",
      detail: `${failed} migration(s) failed or were rolled back`,
      latencyMs: o.latencyMs,
    };
  }
  if (pending > 0) {
    return {
      component: "migrations",
      status: "degraded",
      detail: `${pending} migration(s) pending (not yet applied)`,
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
  const { ready, pending, actionRequired, total } = o.value!;
  if (total === 0) {
    return { component: "connectors", status: "ok", detail: "no connectors configured", latencyMs: o.latencyMs };
  }
  const attention = actionRequired + pending;
  if (attention > 0) {
    const parts: string[] = [];
    if (actionRequired > 0) parts.push(`${actionRequired} need action required (reconnect)`);
    if (pending > 0) parts.push(`${pending} pending`);
    return {
      component: "connectors",
      status: "degraded",
      detail: `${ready}/${total} connectors ready; ${parts.join(", ")}`,
      latencyMs: o.latencyMs,
    };
  }
  return {
    component: "connectors",
    status: "ok",
    detail: `${ready}/${total} connectors ready`,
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
 * Vault reachability: attempt to read a fixed health-probe key. A "Secret not found" answer
 * means the vault is REACHABLE but has no such key (ok). Any other error (transport /
 * connection) propagates so the component flips to down. NEVER returns the secret value.
 */
export async function probeVault(deps: {
  readSecret?: (key: string) => Promise<string>;
}): Promise<void> {
  const read = deps.readSecret ?? vaultReadSecret;
  try {
    await read(VAULT_HEALTH_PROBE_KEY);
  } catch (cause) {
    const msg = cause instanceof Error ? cause.message : String(cause);
    // not-found == reachable-but-empty == ok. Match the vault client's "Secret not found"
    // (and the Infisical "secret not found") shapes case-insensitively.
    if (/not found/i.test(msg)) return;
    throw cause;
  }
}

/**
 * Inference reachability per the configured provider, BEST-EFFORT and token-free:
 *   - local (ollama): GET <OLLAMA_BASE_URL>/api/tags (cheap list);
 *   - byo: GET <BYO_INFERENCE_BASE_URL>/models (cheap list);
 *   - hosted (cloud gateway): report mode only, NO outbound ping (never call the gateway;
 *     in self-host mode the gateway is structurally forbidden anyway).
 * Reachability is carried in the result (not thrown) so the configured mode is always reported.
 */
export async function probeInference(deps: {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<InferenceProbeResult> {
  const fetchFn = deps.fetchFn ?? fetch;
  const provider = (process.env[COBRAIN_INFERENCE_PROVIDER_ENV] ?? "").trim().toLowerCase();

  // hosted/cloud: the gateway path. Never pinged (no token spend; self-host forbids it).
  if (provider !== "ollama" && provider !== "byo") {
    // Resolve the deployment mode so a bad COBRAIN_DEPLOYMENT_MODE still surfaces loudly.
    resolveDeploymentMode();
    return { mode: "hosted", reachable: true, detail: "hosted (ConnectAI gateway); not pinged" };
  }

  const mode: InferenceMode = provider === "byo" ? "byo" : "local";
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

  const path = mode === "byo" ? "/models" : "/api/tags";
  const url = `${base.replace(/\/$/, "")}${path}`;
  try {
    const res = await fetchFn(url, { method: "GET" });
    if (!res.ok) {
      return { mode, reachable: false, detail: `${mode} inference returned HTTP ${res.status} from ${base}` };
    }
    return { mode, reachable: true, detail: `${mode} inference responding at ${base}` };
  } catch (cause) {
    const msg = cause instanceof Error ? cause.message : String(cause);
    return { mode, reachable: false, detail: `${mode} inference unreachable at ${base}: ${msg}` };
  }
}

/**
 * Migration state from _prisma_migrations: pending = applied_steps_count rows with no
 * finished_at; failed = rows with a rolled_back_at. A single cheap aggregate. A missing
 * table (never migrated) throws (the relation does not exist), which the mapper turns into
 * a down verdict.
 */
export async function probeMigrations(deps: {
  queryRaw: (sql: string) => Promise<Array<{ pending: bigint | number; failed: bigint | number }>>;
}): Promise<MigrationsProbeResult> {
  const rows = await deps.queryRaw(
    `SELECT
       COUNT(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL) AS pending,
       COUNT(*) FILTER (WHERE rolled_back_at IS NOT NULL) AS failed
     FROM _prisma_migrations`,
  );
  const row = rows[0] ?? { pending: 0, failed: 0 };
  return { pending: Number(row.pending), failed: Number(row.failed) };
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
}): ComponentHealthProbes {
  return {
    database: async () => {
      await deps.prisma.$queryRaw`SELECT 1`;
    },
    migrations: () =>
      probeMigrations({
        queryRaw: (sql) =>
          deps.prisma.$queryRawUnsafe<
            Array<{ pending: bigint | number; failed: bigint | number }>
          >(sql),
      }),
    vault: () => probeVault({}),
    inference: () => probeInference({}),
    connectors: () => probeConnectors({ prisma: deps.prisma, workspaceId: deps.workspaceId }),
  };
}
