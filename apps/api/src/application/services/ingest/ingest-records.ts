// Connector-agnostic ingest entry (M6, step 3). ONE derive pipeline, two sources.
//
// The M1 derive pipeline (ingestGmailBrain) is already connector-agnostic: it
// consumes LakeRecord[] (derived + breadcrumb + participantsHash) through an
// injected `read` source and the injected dispatch/embed/sinks, and never reads a
// raw provider field. The only Gmail-specific seam was the fact-key namespace
// (now `connectorId`-keyed) and the durable Episode.kind (now mapped from the
// record kind). So Calendar LakeRecords flow through the EXACT same chunk -> embed
// -> bi-temporal-fact -> entity -> summary path. M6 does NOT fork a calendar
// pipeline; it exposes this connector-keyed entry so the cross-source `/query`
// works (both sources land as the same Chunk/BrainFact/Episode shapes, told apart
// only by the breadcrumb `provider`).
//
// PRIVACY: unchanged from M1. The records carry only derived text + breadcrumb +
// participantsHash; the durable-write privacy assertion re-runs over the result.
//
// No em dashes (CLAUDE.md).

import type { AppResult } from "@connectai/result";
import type { LakeRecord } from "@connectai/connectors-core";
import {
  ingestGmailBrain,
  type BrainIngestSummary,
  type BrainPersistSinks,
  type IngestDispatch,
  type IngestEmbed,
  type IngestEmbedRaw,
} from "./ingest-gmail.js";

/**
 * Ingest a batch of already-read, already-derived LakeRecords (from ANY connector)
 * through the shared M1 derive pipeline. `connectorId` is carried for fact-key
 * namespacing; the records themselves carry their own `connectorId` / `kind` /
 * breadcrumb, so a mixed batch (Gmail + Calendar) is legal and each record is
 * routed to the right durable Episode.kind + fact-key namespace.
 */
export async function ingestRecords(args: {
  workspaceId: string;
  /** The source connector id (e.g. "gmail" / "google-calendar"). Documentational; the per-record connectorId is authoritative for namespacing. */
  connectorId: string;
  records: readonly LakeRecord[];
  dispatch: IngestDispatch;
  embed: IngestEmbed;
  /**
   * GOVERNED-RAW (.claude/rules/database.md section 2). The raw-chunk embedder. Optional + additive:
   * forwarded to ingestGmailBrain so a connector-agnostic ingest can take the durable-raw path when a
   * caller supplies it AND the records carry rawChunks. When omitted, ingest stays derived-only (no
   * Chunk.rawText). The caller (the live loop composition root) supplies it by DEFAULT (governed-raw
   * is the default substrate); previously this module dropped it, which forced derived-only even when
   * a caller wanted the raw path. NOTE: governed-raw live write is DEFAULT ON (opt-out kill-switch
   * COBRAIN_GOVERNED_RAW=0/false/off); encryption-at-rest of the raw zone (database.md sections 5/7)
   * is a PROD-DEPLOY precondition enforced at the deploy layer before real-user go-live.
   */
  embedRaw?: IngestEmbedRaw;
  sinks: BrainPersistSinks;
  validFrom?: Date;
  onWarn?: (message: string) => void;
}): Promise<AppResult<BrainIngestSummary>> {
  const records = [...args.records];
  return ingestGmailBrain({
    workspaceId: args.workspaceId,
    read: async () => ({ ok: true as const, data: records }),
    dispatch: args.dispatch,
    embed: args.embed,
    ...(args.embedRaw ? { embedRaw: args.embedRaw } : {}),
    sinks: args.sinks,
    ...(args.validFrom ? { validFrom: args.validFrom } : {}),
    ...(args.onWarn ? { onWarn: args.onWarn } : {}),
  });
}
