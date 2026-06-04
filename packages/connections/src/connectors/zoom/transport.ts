// Live ZoomClient over Zoom's official REST API. The access token is supplied by the live factory
// through a token provider backed by a vault-held refresh token. This transport never reads the vault
// and never logs tokens. It lists cloud recordings, resolves each transcript metadata object, downloads
// VTT transcript content, and returns rawText only to ZoomConnector.read() for synthesize-and-discard.

import { err, ok, type AppResult } from "@connectai/result";
import type { ReadWindow } from "@connectai/connectors-core";
import type { ZoomClient, ZoomTranscript } from "../zoom-connector.js";

const ZOOM_API_BASE = "https://api.zoom.us/v2";
const PAGE_SIZE = 30;
const ZOOM_CURSOR_PREFIX = "zoom:v1:";

type Fetcher = typeof fetch;

export type ZoomAccessTokenProvider = () => Promise<AppResult<string>>;

type ZoomCursorPayload = {
  watermark?: string;
  processedExternalIds: string[];
};

type ZoomCursorState = ZoomCursorPayload & { structured: boolean };

export function createZoomTransport(args: {
  getAccessToken: ZoomAccessTokenProvider;
  fetcher?: Fetcher;
}): ZoomClient {
  const apiBase = process.env["ZOOM_API_URL"] ?? ZOOM_API_BASE;
  const fetcher = args.fetcher ?? fetch;

  async function authHeaders(): Promise<AppResult<Record<string, string>>> {
    const token = await args.getAccessToken();
    if (!token.ok) return token;
    return ok({ authorization: `Bearer ${token.data}`, accept: "application/json" });
  }

  async function getJson(path: string): Promise<AppResult<{ status: number; data: any }>> {
    const headers = await authHeaders();
    if (!headers.ok) return headers;
    let response: Response;
    try {
      response = await fetcher(`${apiBase}${path}`, { headers: headers.data });
    } catch (cause) {
      return err({
        code: "ZOOM_PROVIDER_UNREACHABLE",
        message: cause instanceof Error ? cause.message : "Zoom fetch failed",
        statusHint: 502,
      });
    }
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return err({
        code: classify(response.status),
        message: `Zoom API failed (HTTP ${response.status})`,
        statusHint: response.status,
      });
    }
    return ok({ status: response.status, data });
  }

  async function downloadTranscript(url: string): Promise<AppResult<string>> {
    const parsed = parseZoomDownloadUrl(url);
    if (!parsed.ok) return parsed;
    const headers = await authHeaders();
    if (!headers.ok) return headers;
    let response: Response;
    try {
      response = await fetcher(parsed.data, { headers: headers.data, redirect: "follow" });
    } catch (cause) {
      return err({
        code: "ZOOM_TRANSCRIPT_DOWNLOAD_FAILED",
        message: cause instanceof Error ? cause.message : "Zoom transcript download failed",
        statusHint: 502,
      });
    }
    if (!response.ok) {
      return err({
        code: classify(response.status),
        message: `Zoom transcript download failed (HTTP ${response.status})`,
        statusHint: response.status,
      });
    }
    return ok(await response.text());
  }

  function classify(status: number): string {
    if (status === 401) return "ZOOM_UNAUTHORIZED";
    if (status === 403) return "ZOOM_FORBIDDEN";
    if (status === 429) return "ZOOM_RATE_LIMITED";
    return "ZOOM_PROVIDER_ERROR";
  }

  return {
    async ping(): Promise<AppResult<string>> {
      const res = await getJson("/users/me");
      if (!res.ok) return res;
      const id = typeof res.data.data?.id === "string" ? res.data.data.id : "zoom-user";
      return ok(id);
    },

    async listTranscripts({
      window,
    }: {
      window?: ReadWindow;
    }): Promise<AppResult<{ items: ZoomTranscript[]; nextCursor?: string }>> {
      const cursorState = parseZoomCursor(window?.sinceCursor);
      const lowerBound = cursorState.watermark
        ? new Date(cursorState.watermark)
        : window?.after
          ? window.after
          : undefined;
      const upperBound = window?.before;
      const cap = window?.limit && window.limit > 0 ? window.limit : undefined;
      const exactLowerBound =
        lowerBound && !cursorState.structured ? lowerBound : undefined;

      const paramsBase = new URLSearchParams({ page_size: String(PAGE_SIZE) });
      if (lowerBound) paramsBase.set("from", toZoomDate(lowerBound));
      if (upperBound) paramsBase.set("to", toZoomDate(upperBound));

      const items: ZoomTranscript[] = [];
      let pageToken: string | undefined;
      let watermark = cursorState.watermark ?? lowerBound?.toISOString();
      const processedExternalIds = new Set(cursorState.processedExternalIds);

      for (;;) {
        const params = new URLSearchParams(paramsBase);
        if (pageToken) params.set("next_page_token", pageToken);
        const page = await getJson(`/users/me/recordings?${params.toString()}`);
        if (!page.ok) return page;

        const meetings: any[] = Array.isArray(page.data.data?.meetings)
          ? page.data.data.meetings
          : [];
        for (const meeting of meetings) {
          if (!hasTranscriptFile(meeting)) continue;
          const meetingId = meetingExternalId(meeting);
          if (!meetingId) {
            return err({
              code: "ZOOM_TRANSCRIPT_MISSING",
              message: "Zoom recording had no meeting id.",
              statusHint: 404,
            });
          }
          if (processedExternalIds.has(meetingId)) continue;
          const unit = await readMeetingTranscript(meeting);
          if (!unit.ok) {
            if (
              unit.error.code === "ZOOM_TRANSCRIPT_NOT_READY" ||
              unit.error.code === "ZOOM_TRANSCRIPT_MISSING"
            ) {
              continue;
            }
            return unit;
          }
          const stamp = unit.data.occurredAt?.toISOString();
          if (
            stamp &&
            exactLowerBound &&
            new Date(stamp).getTime() <= exactLowerBound.getTime()
          ) {
            continue;
          }
          items.push(unit.data);
          if (stamp) {
            const stampDay = cursorIsoDate(stamp);
            const priorWatermarkDay = watermark ? cursorIsoDate(watermark) : undefined;
            if (!watermark || stamp > watermark) {
              if (priorWatermarkDay && stampDay > priorWatermarkDay) {
                processedExternalIds.clear();
              }
              watermark = stamp;
            }
            if (!watermark || stampDay === cursorIsoDate(watermark)) {
              processedExternalIds.add(unit.data.externalId);
            }
          } else if (watermark) {
            processedExternalIds.add(unit.data.externalId);
          }
          if (cap && items.length >= cap) break;
        }

        if (cap && items.length >= cap) break;
        pageToken =
          typeof page.data.data?.next_page_token === "string" &&
          page.data.data.next_page_token.length > 0
            ? page.data.data.next_page_token
            : undefined;
        if (!pageToken) break;
      }

      const nextCursor = watermark
        ? encodeZoomCursor({
            watermark,
            processedExternalIds: Array.from(processedExternalIds),
          })
        : undefined;
      return ok({ items, ...(nextCursor ? { nextCursor } : {}) });
    },
  };

  async function readMeetingTranscript(meeting: any): Promise<AppResult<ZoomTranscript>> {
    const meetingId = meetingExternalId(meeting);
    if (!meetingId) {
      return err({
        code: "ZOOM_TRANSCRIPT_MISSING",
        message: "Zoom recording had no meeting id.",
        statusHint: 404,
      });
    }
    const transcript = await getJson(
      `/meetings/${encodeURIComponent(meetingId)}/transcript`,
    );
    if (!transcript.ok) {
      if (transcript.error.statusHint === 404) {
        return err({
          code: "ZOOM_TRANSCRIPT_MISSING",
          message: "Zoom meeting transcript does not exist.",
          statusHint: 404,
        });
      }
      return transcript;
    }

    const body: any = transcript.data.data;
    if (body?.can_download !== true || typeof body?.download_url !== "string") {
      return err({
        code: "ZOOM_TRANSCRIPT_NOT_READY",
        message: "Zoom meeting transcript is not ready for download.",
        statusHint: 409,
      });
    }

    const downloaded = await downloadTranscript(body.download_url);
    if (!downloaded.ok) return downloaded;

    const speakerHandles = extractSpeakerHandles(downloaded.data);
    const hostId = typeof body?.host_id === "string" ? body.host_id : "";
    const participantHandles = Array.from(
      new Set([...speakerHandles, hostId].filter((value) => value.length > 0)),
    );
    const createdAt =
      typeof body?.transcript_created_time === "string"
        ? new Date(body.transcript_created_time)
        : typeof meeting?.start_time === "string"
          ? new Date(meeting.start_time)
          : null;

    return ok({
      externalId: meetingId,
      occurredAt: createdAt,
      rawText: `${typeof meeting?.topic === "string" ? meeting.topic : ""}\n${downloaded.data}`.trim(),
      participantHandles,
      permalink: meetingPermalink(meeting),
    });
  }
}

function parseZoomDownloadUrl(url: string): AppResult<string> {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") {
      return err({
        code: "ZOOM_DOWNLOAD_URL_REJECTED",
        message: "Zoom transcript download URL must be https.",
        statusHint: 400,
      });
    }
    if (!isZoomHost(parsed.hostname)) {
      return err({
        code: "ZOOM_DOWNLOAD_URL_REJECTED",
        message: "Zoom transcript download URL host is not allowed.",
        statusHint: 400,
      });
    }
    return ok(parsed.toString());
  } catch {
    return err({
      code: "ZOOM_DOWNLOAD_URL_REJECTED",
      message: "Zoom transcript download URL is invalid.",
      statusHint: 400,
    });
  }
}

function isZoomHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "zoom.us" || lower.endsWith(".zoom.us");
}

function toZoomDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function parseZoomCursor(cursor: string | undefined): ZoomCursorState {
  if (!cursor) return { processedExternalIds: [], structured: false };
  if (!cursor.startsWith(ZOOM_CURSOR_PREFIX)) {
    if (!isValidDate(cursor)) return { processedExternalIds: [], structured: false };
    return {
      watermark: new Date(cursor).toISOString(),
      processedExternalIds: [],
      structured: false,
    };
  }

  try {
    const decoded = JSON.parse(
      Buffer.from(cursor.slice(ZOOM_CURSOR_PREFIX.length), "base64url").toString("utf8"),
    ) as { watermark?: unknown; processedExternalIds?: unknown };
    const watermark =
      typeof decoded.watermark === "string" && isValidDate(decoded.watermark)
        ? new Date(decoded.watermark).toISOString()
        : undefined;
    const processedExternalIds = Array.isArray(decoded.processedExternalIds)
      ? decoded.processedExternalIds.filter(
          (id): id is string => typeof id === "string" && id.length > 0,
        )
      : [];
    return { ...(watermark ? { watermark } : {}), processedExternalIds, structured: true };
  } catch {
    return { processedExternalIds: [], structured: false };
  }
}

function encodeZoomCursor(state: ZoomCursorPayload): string {
  return `${ZOOM_CURSOR_PREFIX}${Buffer.from(
    JSON.stringify({
      watermark: state.watermark,
      processedExternalIds: Array.from(new Set(state.processedExternalIds)).sort(),
    }),
    "utf8",
  ).toString("base64url")}`;
}

function isValidDate(value: string): boolean {
  return !Number.isNaN(new Date(value).getTime());
}

function cursorIsoDate(value: string): string {
  return value.slice(0, 10);
}

function meetingExternalId(meeting: any): string {
  if (typeof meeting?.uuid === "string" && meeting.uuid) return meeting.uuid;
  if (typeof meeting?.id === "string" && meeting.id) return meeting.id;
  if (typeof meeting?.id === "number") return String(meeting.id);
  return "";
}

function hasTranscriptFile(meeting: any): boolean {
  const files: any[] = Array.isArray(meeting?.recording_files)
    ? meeting.recording_files
    : [];
  return files.some((file) => {
    const fileType = typeof file?.file_type === "string" ? file.file_type : "";
    const recordingType =
      typeof file?.recording_type === "string" ? file.recording_type : "";
    return fileType === "TRANSCRIPT" || recordingType === "audio_transcript";
  });
}

function meetingPermalink(meeting: any): string {
  if (typeof meeting?.share_url === "string" && meeting.share_url) {
    return safeZoomPermalink(meeting.share_url);
  }
  const files: any[] = Array.isArray(meeting?.recording_files)
    ? meeting.recording_files
    : [];
  const playable = files.find((file) => typeof file?.play_url === "string" && file.play_url);
  return typeof playable?.play_url === "string" ? safeZoomPermalink(playable.play_url) : "";
}

function safeZoomPermalink(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || !isZoomHost(parsed.hostname)) return "";
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return "";
  }
}

function extractSpeakerHandles(vtt: string): string[] {
  const speakers = new Set<string>();
  const pattern = /<v\s+([^>]+)>/g;
  let match = pattern.exec(vtt);
  while (match) {
    const speaker = match[1]?.trim();
    if (speaker) speakers.add(`speaker:${speaker}`);
    match = pattern.exec(vtt);
  }
  return Array.from(speakers);
}
