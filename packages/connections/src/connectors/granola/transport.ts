// The live GranolaClient over Granola's official REST API (https://public-api.granola.ai/v1). The
// grn_ key is injected by the live factory (read from the vault); this transport never reads the vault
// and never logs the key. It honors the M3 window (window.after / window.sinceCursor -> created_after,
// window.limit -> a soft page cap) and returns the advanced created-at watermark as nextCursor.
//
// PRIVACY: the transport returns GranolaNote.rawText (summary + transcript) for the connector to
// synthesize-and-discard. Nothing here writes a durable row; the raw text never leaves the connector's
// read() iteration.

import { err, ok, type AppResult } from "@connectai/result";
import type { ReadWindow } from "@connectai/connectors-core";
import type { GranolaClient, GranolaNote } from "../granola-connector.js";

const GRANOLA_API_BASE = "https://public-api.granola.ai/v1";

type Fetcher = typeof fetch;
type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : null;
}

function stringField(value: unknown, key: string): string | undefined {
  const record = asRecord(value);
  const field = record?.[key];
  return typeof field === "string" && field.length > 0 ? field : undefined;
}

function authHeaders(apiKey: string): Record<string, string> {
  return { authorization: `Bearer ${apiKey}`, accept: "application/json" };
}

export function createGranolaTransport(args: { apiKey: string; fetcher?: Fetcher }): GranolaClient {
  const apiBase = process.env["GRANOLA_API_URL"] ?? GRANOLA_API_BASE;
  const fetcher = args.fetcher ?? fetch;

  // A thin { ok, status, data } fetch wrapper, matching the Gmail transport's discipline. `data` is the
  // parsed provider JSON (untyped at the boundary, exactly like the lifted Gmail transports).
  async function getJson(path: string): Promise<{ ok: boolean; status: number; data: unknown }> {
    const response = await fetcher(`${apiBase}${path}`, { headers: authHeaders(args.apiKey) });
    const data: unknown = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, data };
  }

  function classify(status: number): string {
    return status === 401 || status === 403 ? "GRANOLA_KEY_INVALID" : "GRANOLA_PROVIDER_ERROR";
  }

  return {
    async ping(): Promise<AppResult<string>> {
      const res = await getJson("/notes?limit=1");
      if (!res.ok) {
        return err({
          code: classify(res.status),
          message: `Granola ping failed (HTTP ${res.status})`,
          statusHint: res.status,
        });
      }
      return ok("granola-key-valid");
    },

    async listNotes({
      window,
    }: {
      window?: ReadWindow;
    }): Promise<AppResult<{ items: GranolaNote[]; nextCursor?: string }>> {
      // The API only returns notes that already have a summary + transcript (the documented backfill
      // gap). window.sinceCursor (the persisted created-at watermark) takes precedence over window.after.
      const createdAfter =
        window?.sinceCursor ?? (window?.after ? window.after.toISOString() : undefined);
      const cap = window?.limit && window.limit > 0 ? window.limit : undefined;

      const items: GranolaNote[] = [];
      let cursor: string | undefined;
      let watermark: string | undefined = createdAfter;

      // Drain the note-list pages within the window, enriching each note with its transcript.
      for (;;) {
        const params = new URLSearchParams();
        if (createdAfter) params.set("created_after", createdAfter);
        if (cursor) params.set("cursor", cursor);
        const page = await getJson(`/notes?${params.toString()}`);
        if (!page.ok) {
          return err({
            code: classify(page.status),
            message: `Granola list failed (HTTP ${page.status})`,
            statusHint: page.status,
          });
        }

        const pageRecord = asRecord(page.data);
        const notes: unknown[] = Array.isArray(pageRecord?.["notes"])
          ? pageRecord["notes"]
          : Array.isArray(page.data)
            ? page.data
            : [];

        for (const note of notes) {
          const noteId = stringField(note, "id") ?? "";
          if (!noteId) continue;
          // The list endpoint omits the transcript; fetch it per note.
          const detail = await getJson(`/notes/${encodeURIComponent(noteId)}?include=transcript`);
          const d = detail.ok ? detail.data : note;
          const dRecord = asRecord(d);
          const noteRecord = asRecord(note);
          const turns: unknown[] = Array.isArray(dRecord?.["transcript"]) ? dRecord["transcript"] : [];
          const summary = stringField(d, "summary") ?? "";
          const transcriptText = turns
            .map((t) => stringField(t, "text") ?? "")
            .join("\n");
          const participantHandles = Array.from(
            new Set(turns.map((t) => stringField(t, "speaker") ?? "").filter((s) => s.length > 0)),
          );
          const createdAt = stringField(dRecord, "created_at") ?? stringField(noteRecord, "created_at");

          items.push({
            externalId: noteId,
            occurredAt: createdAt ? new Date(createdAt) : null,
            // summary + transcript: the transient raw material the connector synthesizes then drops.
            rawText: `${summary}\n${transcriptText}`.trim(),
            participantHandles,
            permalink: `https://notes.granola.ai/d/${encodeURIComponent(noteId)}`,
          });

          if (createdAt && (!watermark || createdAt > watermark)) watermark = createdAt;
          if (cap && items.length >= cap) break;
        }

        if (cap && items.length >= cap) break;
        const hasMore = Boolean(pageRecord?.["hasMore"]);
        cursor = stringField(pageRecord, "cursor");
        if (!hasMore || !cursor) break;
      }

      return ok({ items, ...(watermark ? { nextCursor: watermark } : {}) });
    },
  };
}
