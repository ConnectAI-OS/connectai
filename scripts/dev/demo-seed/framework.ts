// Demo-seed framework: the connector-agnostic orchestrator that drives synthetic provider data through
// the REAL ConnectAI ingest pipeline into the self-host Postgres + Ollama, one connector at a time.
//
// runDemoSeed is a PURE driver over injected effects (ensureWorkspace / ensureConnection / ingest), so
// its orchestration contract is unit-tested without a DB or Ollama. The real effects (real Prisma
// upserts + buildBrainSinks + ingestRecords + the Ollama embedders) are wired in run.ts and proven
// against the running self-host stack. A DemoConnectorSeed knows how to turn synthetic provider data
// into REAL connector-emitted LakeRecords (it wires the real connector against synthetic transports),
// so the data lands exactly as a customer's would.
//
// IDEMPOTENT: ensureWorkspace / ensureConnection upsert by stable id, and the real ingest sinks
// dedupe episodes by (workspaceId, provider, externalId), so re-running the seed never duplicates.
//
// No em dashes (CLAUDE.md).
import type { LakeRecord } from "@connectai/connectors-core";

/** One connector's contribution to the demo substrate. */
export interface DemoConnectorSeed {
  /** Matches ConnectorType.key (e.g. "gmail"); selects the catalog row + the Connection. */
  readonly connectorKey: string;
  /** The ExternalProvider enum value (e.g. "GMAIL"); stamped on the ProviderAccount + breadcrumbs. */
  readonly provider: string;
  /** LakeRecord namespacing id passed to ingestRecords (e.g. "gmail"). */
  readonly connectorId: string;
  /**
   * Produce REAL connector-emitted LakeRecords from this seed's synthetic data. Implementations wire
   * the genuine connector (transports/parsers) against canned provider payloads, so rawChunks are
   * connector-emitted, not hand-built.
   */
  read(ctx: { workspaceId: string; providerAccountId: string }): Promise<readonly LakeRecord[]>;
}

/** The side-effecting operations the orchestrator depends on (real impls in run.ts; faked in tests). */
export interface DemoSeedEffects {
  /** Idempotently ensure the demo Workspace (and the connector catalog) exist. */
  ensureWorkspace(workspaceId: string): Promise<void>;
  /** Idempotently ensure the Connection + ProviderAccount for one connector; returns stable ids. */
  ensureConnection(args: {
    workspaceId: string;
    connectorKey: string;
    provider: string;
  }): Promise<{ connectionId: string; providerAccountId: string }>;
  /** Run the REAL ingest pipeline for one connector's records under its connection. */
  ingest(args: {
    workspaceId: string;
    connectorKey: string;
    connectorId: string;
    connectionId: string;
    records: readonly LakeRecord[];
  }): Promise<{ episodes: number; chunks: number }>;
}

export interface DemoConnectorResult {
  readonly connectorKey: string;
  readonly records: number;
  readonly episodes: number;
  readonly chunks: number;
}

export interface DemoSeedResult {
  readonly perConnector: readonly DemoConnectorResult[];
}

/**
 * Drive every connector seed through the real ingest. The workspace is ensured once up front; then
 * each seed gets its connection ensured (stable id) and its real records ingested under that
 * connection. A seed that yields zero records still ensures its connection (so the demo shows the
 * source as connected) but skips ingest.
 */
export async function runDemoSeed(args: {
  workspaceId: string;
  seeds: readonly DemoConnectorSeed[];
  effects: DemoSeedEffects;
  onLog?: (message: string) => void;
}): Promise<DemoSeedResult> {
  const { workspaceId, seeds, effects } = args;
  const log = args.onLog ?? (() => {});

  await effects.ensureWorkspace(workspaceId);
  log(`workspace ${workspaceId} ready`);

  const perConnector: DemoConnectorResult[] = [];
  for (const seed of seeds) {
    const { connectionId, providerAccountId } = await effects.ensureConnection({
      workspaceId,
      connectorKey: seed.connectorKey,
      provider: seed.provider,
    });
    const records = await seed.read({ workspaceId, providerAccountId });
    if (records.length === 0) {
      log(`${seed.connectorKey}: 0 records (connection ready, nothing to ingest)`);
      perConnector.push({ connectorKey: seed.connectorKey, records: 0, episodes: 0, chunks: 0 });
      continue;
    }
    const { episodes, chunks } = await effects.ingest({
      workspaceId,
      connectorKey: seed.connectorKey,
      connectorId: seed.connectorId,
      connectionId,
      records,
    });
    log(`${seed.connectorKey}: ${records.length} records -> ${episodes} episodes, ${chunks} chunks`);
    perConnector.push({ connectorKey: seed.connectorKey, records: records.length, episodes, chunks });
  }

  return { perConnector };
}
