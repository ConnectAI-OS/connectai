// NotionConnector: the connector-platform Notion source, a DOCUMENT-kind connector built through the
// connector factory (Slack is the closest template: OAuth-token, capability-vs-scope model, an
// optional capability that would leak a forbidden field if requested). Read-only in MVP, API mechanism
// over Notion's REST API, authenticated by a bot access_token. Same DI shape as the shipped Gmail /
// Granola / Slack connectors so it stays unit-testable without network: the live transport is injected
// as `client`.
//
// PRIVACY (database rules section 2, GOVERNED-RAW; NOTION_CONNECTOR.md section 6): read() enumerates
// each shared page, synthesizes derived text from the block tree (and any database-row property text),
// and (as of S5) ALSO emits that raw page text (block tree + title + property text) on the dedicated
// `rawChunks` field (the durable retrieval substrate, database rules section 2, allowed durable:
// chunked raw provider content), token-windowed via the shared windowRawText. Raw is allowed THERE and
// nowhere else: the returned LakeRecord's `derived` stays synthesized, the breadcrumb is { provider:
// 'NOTION', externalId: pageId, permalink }, and participantsHash is a SINGLE opaque digest over the
// page actor user IDS (created_by.id + last_edited_by.id, plus People-property ids for database rows).
// Raw page titles, block text, per-block ids, and author display names / email addresses never appear
// in any NON-rawChunks field. The no-email user capability is mandatory, so an email can never enter
// even the transient zone.

import { err, ok, type AppResult } from "@connectai/result";
import type {
  Connector,
  CapabilityDescriptor,
  LakeRecord,
  ReadResult,
  ReadWindow,
  ActionOutcome,
  ConnectionStatus,
  ReadQuery,
  ConnectorAction,
} from "@connectai/connectors-core";
import { hashParticipants } from "./privacy.js";
import { windowRawText } from "./raw-window.js";

const NOTION_CONNECTOR_ID = "notion";
const NOTION_PROVIDER = "NOTION";
// Notion has no Google-style granular OAuth scopes (NOTION_CONNECTOR.md section 3.2). Access is the
// intersection of declared integration capabilities and per-page sharing. The connector reports the
// granted integration capabilities as the scope list. The MVP required capabilities: read content plus
// the WITHOUT-email user variant (the with-email variant is forbidden, section 6.3 and 14).
const NOTION_DEFAULT_SCOPES = ["read_content", "read_user_no_email"];

// A Notion page reduced to what the connector needs. `rawText` (the synthesized-and-discarded block
// tree plus any database-row property text and the title) is the transient material the synthesizer
// consumes; it is NEVER placed on a LakeRecord. `participantHandles` are the page actor user IDS
// (created_by.id, last_edited_by.id, People-property ids), hashed-and-discarded. No display names, no
// emails: the no-email user capability means an email is never even fetched.
export interface NotionPage {
  // The episode-unit id: the Notion page id (UUID). The only per-unit provider id allowed to persist.
  externalId: string;
  // The page last_edited_time as a Date: the valid-time anchor the watermark tracks.
  occurredAt: Date | null;
  // The page block text (and title / property text): feeds the synthesizer AND the durable rawChunks
  // substrate (GOVERNED-RAW, database rules section 2). Carried verbatim ONLY on rawChunks.
  rawText: string;
  // The page actor user ids (created_by.id, last_edited_by.id, People-property ids), cleartext and
  // transient. Consumed by hashParticipants() then dropped; never returned on a LakeRecord.
  participantHandles: string[];
  // The canonical notion.so page URL (re-fetchable live). Best-effort: may be empty when the transport
  // could not resolve it (the breadcrumb degrades honestly, database rules section 6).
  permalink: string;
}

// The provider client the live factory injects (the REST transport). It honors the window
// (window.sinceCursor / window.after -> the last_edited_time lower bound) and returns the max
// last_edited_time observed serialized as nextCursor.
export interface NotionClient {
  listPages(args: { window?: ReadWindow }): Promise<
    AppResult<{ items: NotionPage[]; nextCursor?: string }>
  >;
  // A cheap liveness + token-validity probe (GET /v1/users/me). A failure (401 on a revoked token /
  // removed integration) is the re-auth signal mapped to ACTION_REQUIRED; a transient fault is ERROR.
  retrieveSelf(): Promise<AppResult<string>>;
}

// raw -> derived. The ONLY code that sees raw page text; its output is the only thing that reaches a
// LakeRecord. The default never echoes raw text, so even before a real synthesizer is wired the
// boundary stays body-free. The live ingest path injects the local-model synthesizer.
export type NotionSynthesize = (input: { text: string }) => string | Promise<string>;
const defaultSynthesize: NotionSynthesize = () =>
  "Notion page (derived summary pending; synthesizer not wired).";

// Optional resolver from a Notion user id to a stable handle for hashing. When omitted the connector
// hashes the raw Notion user ids directly (still opaque after hashParticipants()). Either way the input
// is consumed transiently and only the sha256 digest survives. The resolver MUST stay id-based: the
// no-email user capability means no display name / email is available to leak (NOTION_CONNECTOR.md
// section 6.3).
export type NotionParticipantsResolver = (userIds: string[]) => string[];

export type NotionConnectorDeps = {
  client?: NotionClient;
  synthesize?: NotionSynthesize;
  resolveParticipants?: NotionParticipantsResolver;
  // The granted integration capabilities recorded on the connection session, surfaced via
  // capabilities().scopes. Defaults to the MVP required-read capability set when omitted.
  scopes?: readonly string[];
};

function notIntegrated(operation: string): AppResult<never> {
  return err({
    code: "NOTION_CONNECTOR_NOT_INTEGRATED",
    message: `${operation} is not configured for this connector context`,
    statusHint: 501,
  });
}

export class NotionConnector implements Connector {
  constructor(private readonly deps: NotionConnectorDeps = {}) {}

  capabilities(): CapabilityDescriptor {
    return {
      connectorId: NOTION_CONNECTOR_ID,
      provider: NOTION_PROVIDER,
      reads: ["document"],
      // Read-only in MVP. The post-MVP append_block / create_page actions are specced
      // (NOTION_CONNECTOR.md section 12) but not enabled, so actions stays empty.
      actions: [],
      // Notion capabilities, NOT OAuth scopes (section 3.2). The live factory overrides these with the
      // actually-granted capabilities recorded on the connection session.
      scopes: this.deps.scopes ? [...this.deps.scopes] : [...NOTION_DEFAULT_SCOPES],
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
    if (query.kind !== "document") {
      return err({
        code: "NOTION_READ_KIND_UNSUPPORTED",
        message: `NotionConnector cannot read kind '${query.kind}'`,
        statusHint: 400,
      });
    }
    if (!this.deps.client) return notIntegrated("Notion read");

    // Honor the window (window.sinceCursor / window.after -> the last_edited_time lower bound). The
    // transport drains the search pages and per-page block trees internally within the window.
    const listed = await this.deps.client.listPages({ window: query.window });
    if (!listed.ok) return listed;

    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const resolveParticipants = this.deps.resolveParticipants;
    const records: LakeRecord[] = [];

    for (const page of listed.data.items) {
      // GOVERNED-RAW: rawText (block tree + title + property text) feeds the synthesizer AND the durable
      // rawChunks substrate below. It stays out of every NON-rawChunks field; the derived line is
      // synthesized.
      const derived = await synthesize({ text: page.rawText });
      // The page rawText is token-windowed onto rawChunks (database rules section 2, allowed durable:
      // chunked raw provider content) via the shared windowRawText. Omitted when the page is empty.
      const rawChunks = windowRawText(page.rawText);
      // The actor user ids feed the one-way hash here, then are dropped. When a resolver is wired it
      // maps ids to stable handles first; either way only the SINGLE sha256 digest survives. Ids only,
      // never names, never emails (NOTION_CONNECTOR.md section 5).
      const handles = resolveParticipants
        ? resolveParticipants(page.participantHandles)
        : page.participantHandles;
      const participantsHash = hashParticipants(handles);

      records.push({
        connectorId: NOTION_CONNECTOR_ID,
        kind: "document",
        derived,
        breadcrumb: {
          provider: NOTION_PROVIDER,
          externalId: page.externalId,
          // Omit a best-effort-failed permalink rather than emit an empty string (degrade honestly).
          ...(page.permalink ? { permalink: page.permalink } : {}),
        },
        occurredAt: page.occurredAt,
        ...(participantsHash ? { participantsHash } : {}),
        ...(rawChunks.length > 0 ? { rawChunks } : {}),
      });
    }

    // The advanced last_edited_time watermark (max observed, serialized) the orchestrator persists as
    // Connection.syncCursor and passes back as the next window.sinceCursor.
    return ok({ records, nextCursor: listed.data.nextCursor });
  }

  async act(action: ConnectorAction): Promise<AppResult<ActionOutcome>> {
    // Notion is read-only in MVP: it has no act capabilities. Reject every action kind. The post-MVP
    // append_block / create_page actions (NOTION_CONNECTOR.md section 12) are not enabled here.
    return err({
      code: "NOTION_ACT_UNSUPPORTED",
      message: `NotionConnector is read-only and cannot act on kind '${action.kind}'`,
      statusHint: 400,
    });
  }

  async healthCheck(): Promise<AppResult<ConnectionStatus>> {
    if (!this.deps.client) return notIntegrated("Notion health check");
    // GET /v1/users/me is the canonical liveness probe (NOTION_CONNECTOR.md section 9). A 401
    // (token revoked / integration removed / refresh failed) is the re-auth signal mapped to
    // ACTION_REQUIRED, never a thrown error. A transient 5xx / network fault maps to ERROR.
    const probe = await this.deps.client.retrieveSelf();
    if (probe.ok) return ok({ state: "HEALTHY" });
    const code = probe.error.code;
    const isReauth =
      code === "NOTION_UNAUTHORIZED" || code === "NOTION_RESTRICTED_CAPABILITY";
    if (isReauth) {
      return ok({
        state: "ACTION_REQUIRED",
        reason: `Notion auth check failed (${code}); re-authorize the connection.`,
      });
    }
    return ok({
      state: "ERROR",
      reason: `Notion auth check error (${code}).`,
    });
  }
}
