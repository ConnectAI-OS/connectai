// GranolaConnector: the connector-platform Granola source, the first connector built through the
// connector factory. Read-only (a meeting-notes source), API mechanism over Granola's official REST
// API, authenticated by a static `grn_` key (key-paste, not OAuth). Same DI shape as the shipped
// GmailConnector so it stays unit-testable without network: the live transport is injected as `client`.
//
// PRIVACY (database rules section 2, GOVERNED-RAW): read() fetches each note, synthesizes derived text
// from the transcript + summary, and (as of S5) ALSO emits that raw note text (diarized transcript +
// summary) on the dedicated `rawChunks` field (the durable retrieval substrate, database rules section
// 2, allowed durable: chunked raw provider content), token-windowed via the shared windowRawText. Raw
// is allowed THERE and nowhere else: the returned LakeRecord's `derived` stays synthesized, the
// breadcrumb is { provider: 'GRANOLA', externalId: noteId, permalink }, and participantsHash is a
// single opaque digest over the speaker handles. Raw transcript turns, the summary body, the note
// title, and owner name / email never appear in any NON-rawChunks field.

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
import { refreshProbeToStatus } from "./connector-helpers.js";

const GRANOLA_CONNECTOR_ID = "granola";
const GRANOLA_PROVIDER = "GRANOLA";
// The grn_ key is a key-paste, not an OAuth grant, so capabilities().scopes marks the model rather than
// carrying real scope strings (matches the spec: capabilities().scopes = ['api_key']).
const GRANOLA_SCOPES = ["api_key"];

// A Granola note reduced to what the connector needs. `rawText` (diarized transcript turns + the
// generated summary) feeds the synthesizer AND the durable rawChunks substrate (GOVERNED-RAW, database
// rules section 2); it is carried verbatim ONLY on rawChunks, never on any other field.
// `participantHandles` are speaker handles, hashed-and-discarded.
export interface GranolaNote {
  externalId: string;
  occurredAt: Date | null;
  rawText: string;
  participantHandles: string[];
  permalink: string;
}

// The provider client the live factory injects (the API transport). It honors the M3 window
// (Granola maps window.after -> created_after, window.sinceCursor -> the persisted created-at
// watermark) and returns the advanced watermark as nextCursor.
export interface GranolaClient {
  listNotes(args: { window?: ReadWindow }): Promise<
    AppResult<{ items: GranolaNote[]; nextCursor?: string }>
  >;
  // A cheap liveness + key-validity probe (GET /v1/notes?limit=1). A failure (401 on an invalid or
  // revoked grn_ key) is the re-auth signal.
  ping(): Promise<AppResult<string>>;
}

// raw -> derived. The ONLY code that sees raw transcript / summary text; its output is the only thing
// that reaches a LakeRecord. The default never echoes raw text, so even before a real synthesizer is
// wired the boundary stays body-free. The live ingest path injects the local-model synthesizer.
export type GranolaSynthesize = (input: { text: string }) => string | Promise<string>;
const defaultSynthesize: GranolaSynthesize = () =>
  "Granola meeting transcript (derived summary pending; synthesizer not wired).";

export type GranolaConnectorDeps = {
  client?: GranolaClient;
  synthesize?: GranolaSynthesize;
};

function notIntegrated(operation: string): AppResult<never> {
  return err({
    code: "GRANOLA_CONNECTOR_NOT_INTEGRATED",
    message: `${operation} is not configured for this connector context`,
    statusHint: 501,
  });
}

export class GranolaConnector implements Connector {
  constructor(private readonly deps: GranolaConnectorDeps = {}) {}

  capabilities(): CapabilityDescriptor {
    return {
      connectorId: GRANOLA_CONNECTOR_ID,
      provider: GRANOLA_PROVIDER,
      reads: ["meeting.transcript"],
      actions: [],
      scopes: [...GRANOLA_SCOPES],
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
    if (query.kind !== "meeting.transcript") {
      return err({
        code: "GRANOLA_READ_KIND_UNSUPPORTED",
        message: `GranolaConnector cannot read kind '${query.kind}'`,
        statusHint: 400,
      });
    }
    if (!this.deps.client) return notIntegrated("Granola read");

    // Honor the M3 window (Granola maps window.after -> created_after, window.sinceCursor -> the
    // persisted created-at watermark). The transport drains the window's pages internally.
    const listed = await this.deps.client.listNotes({ window: query.window });
    if (!listed.ok) return listed;

    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const records: LakeRecord[] = [];

    for (const note of listed.data.items) {
      // GOVERNED-RAW: rawText (transcript + summary) feeds the synthesizer AND the durable rawChunks
      // substrate below. It stays out of every NON-rawChunks field; the derived line is synthesized.
      const derived = await synthesize({ text: note.rawText });
      // The note rawText is token-windowed onto rawChunks (database rules section 2, allowed durable:
      // chunked raw provider content) via the shared windowRawText. Omitted when the note is empty.
      const rawChunks = windowRawText(note.rawText);
      // The speaker handles feed the one-way hash here, then are dropped. Granola's own diarization is
      // consumed, never re-derived (engineering ED-4).
      const participantsHash = hashParticipants(note.participantHandles);

      records.push({
        connectorId: GRANOLA_CONNECTOR_ID,
        kind: "meeting.transcript",
        derived,
        breadcrumb: {
          provider: GRANOLA_PROVIDER,
          externalId: note.externalId,
          permalink: note.permalink,
        },
        occurredAt: note.occurredAt,
        ...(participantsHash ? { participantsHash } : {}),
        ...(rawChunks.length > 0 ? { rawChunks } : {}),
      });
    }

    // The advanced created-at watermark the orchestrator persists as Connection.syncCursor and passes
    // back as the next window.sinceCursor.
    return ok({ records, nextCursor: listed.data.nextCursor });
  }

  async act(action: ConnectorAction): Promise<AppResult<ActionOutcome>> {
    // Granola is a read-only source: it has no act capabilities. Reject every action kind.
    return err({
      code: "GRANOLA_ACT_UNSUPPORTED",
      message: `GranolaConnector is read-only and cannot act on kind '${action.kind}'`,
      statusHint: 400,
    });
  }

  async healthCheck(): Promise<AppResult<ConnectionStatus>> {
    if (!this.deps.client) return notIntegrated("Granola health check");
    const client = this.deps.client;
    // A failed ping is the canonical re-auth signal (401 on an invalid / revoked grn_ key, or a plan
    // downgrade that lost API access) mapped to ACTION_REQUIRED, never a thrown error.
    return refreshProbeToStatus(() => client.ping(), "Granola");
  }
}
