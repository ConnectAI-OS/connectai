// ZoomConnector: read-only meeting transcript source over Zoom's official REST API. The connector
// lists cloud recording transcripts, downloads each VTT transcript through the injected client,
// synthesizes derived meeting intelligence, and emits the raw transcript text as the durable
// rawChunks substrate (GOVERNED-RAW, database rules section 2, allowed durable: chunked raw provider
// content), token-windowed via the shared windowRawText.
//
// PRIVACY (GOVERNED-RAW): the diarized transcript text (the primary recall substrate) plus meeting
// topic is carried verbatim ONLY on LakeRecord.rawChunks. Speaker labels, host ids, names, emails,
// and file ids never enter any NON-rawChunks field: the derived line is synthesized, the breadcrumb
// carries only { provider, externalId, permalink }, and participants collapse to one opaque
// participantsHash.

import { err, ok, type AppResult } from "@connectai/result";
import type {
  ActionOutcome,
  CapabilityDescriptor,
  ConnectionStatus,
  Connector,
  ConnectorAction,
  LakeRecord,
  ReadQuery,
  ReadResult,
  ReadWindow,
} from "@connectai/connectors-core";
import { hashParticipants } from "./privacy.js";
import { windowRawText } from "./raw-window.js";

const ZOOM_CONNECTOR_ID = "zoom";
const ZOOM_PROVIDER = "ZOOM";
export const ZOOM_REQUIRED_SCOPES = [
  "user:read:user",
  "cloud_recording:read:list_user_recordings",
  "cloud_recording:read:meeting_transcript",
] as const;

export interface ZoomTranscript {
  externalId: string;
  occurredAt: Date | null;
  rawText: string;
  participantHandles: string[];
  permalink: string;
}

export interface ZoomClient {
  listTranscripts(args: {
    window?: ReadWindow;
  }): Promise<AppResult<{ items: ZoomTranscript[]; nextCursor?: string }>>;
  ping(): Promise<AppResult<string>>;
}

export type ZoomSynthesize = (input: { text: string }) => string | Promise<string>;

const defaultSynthesize: ZoomSynthesize = () =>
  "Zoom meeting transcript (derived summary pending; synthesizer not wired).";

export type ZoomConnectorDeps = {
  client?: ZoomClient;
  synthesize?: ZoomSynthesize;
  scopes?: readonly string[];
};

function notIntegrated(operation: string): AppResult<never> {
  return err({
    code: "ZOOM_CONNECTOR_NOT_INTEGRATED",
    message: `${operation} is not configured for this connector context`,
    statusHint: 501,
  });
}

export class ZoomConnector implements Connector {
  constructor(private readonly deps: ZoomConnectorDeps = {}) {}

  capabilities(): CapabilityDescriptor {
    return {
      connectorId: ZOOM_CONNECTOR_ID,
      provider: ZOOM_PROVIDER,
      reads: ["meeting.transcript"],
      actions: [],
      scopes: this.deps.scopes ? [...this.deps.scopes] : [...ZOOM_REQUIRED_SCOPES],
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
    if (query.kind !== "meeting.transcript") {
      return err({
        code: "ZOOM_READ_KIND_UNSUPPORTED",
        message: `ZoomConnector cannot read kind '${query.kind}'`,
        statusHint: 400,
      });
    }
    if (!this.deps.client) return notIntegrated("Zoom read");

    const listed = await this.deps.client.listTranscripts({ window: query.window });
    if (!listed.ok) return listed;

    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const records: LakeRecord[] = [];

    for (const transcript of listed.data.items) {
      // GOVERNED-RAW: rawText (meeting topic + diarized transcript turns) feeds the synthesizer AND
      // the durable rawChunks substrate below. It stays out of every NON-rawChunks field; the derived
      // line is synthesized.
      const derived = await synthesize({ text: transcript.rawText });
      // The transcript rawText is token-windowed onto rawChunks (database rules section 2, allowed
      // durable: chunked raw provider content) via the shared windowRawText. Omitted when empty.
      const rawChunks = windowRawText(transcript.rawText);
      const participantsHash = hashParticipants(transcript.participantHandles);

      records.push({
        connectorId: ZOOM_CONNECTOR_ID,
        kind: "meeting.transcript",
        derived,
        breadcrumb: {
          provider: ZOOM_PROVIDER,
          externalId: transcript.externalId,
          ...(transcript.permalink ? { permalink: transcript.permalink } : {}),
        },
        occurredAt: transcript.occurredAt,
        ...(participantsHash ? { participantsHash } : {}),
        ...(rawChunks.length > 0 ? { rawChunks } : {}),
      });
    }

    return ok({ records, nextCursor: listed.data.nextCursor });
  }

  async act(action: ConnectorAction): Promise<AppResult<ActionOutcome>> {
    return err({
      code: "ZOOM_ACT_UNSUPPORTED",
      message: `ZoomConnector is read-only and cannot act on kind '${action.kind}'`,
      statusHint: 400,
    });
  }

  async healthCheck(): Promise<AppResult<ConnectionStatus>> {
    if (!this.deps.client) return notIntegrated("Zoom health check");
    const probe = await this.deps.client.ping();
    if (probe.ok) return ok({ state: "HEALTHY" });
    const code = probe.error.code;
    if (
      code === "ZOOM_UNAUTHORIZED" ||
      code === "ZOOM_FORBIDDEN" ||
      code === "OAUTH_REFRESH_FAILED"
    ) {
      return ok({
        state: "ACTION_REQUIRED",
        reason: `Zoom auth check failed (${code}); re-authorize the connection.`,
      });
    }
    return ok({ state: "ERROR", reason: `Zoom auth check error (${code}).` });
  }
}
