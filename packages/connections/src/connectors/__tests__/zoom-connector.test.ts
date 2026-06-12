// Zoom connector contract test: golden harness plus an offline fixture client. No network. The
// fixture's raw transcript, speaker names, meeting topic, and host email are listed in
// knownForbiddenStrings; the harness exempts the governed rawChunks subtree, so this proves those
// raw values appear ONLY on rawChunks and never leak into any NON-rawChunks field (GOVERNED-RAW,
// database rules section 2). A dedicated suite below asserts the durable rawChunks substrate itself.

import { ok } from "@connectai/result";
import { describe, expect, it } from "vitest";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import { lintLakeRecords } from "@connectai/connector-factory";
import type { LakeRecord } from "@connectai/connectors-core";
import { ZoomConnector, type ZoomClient } from "../zoom-connector.js";
import { createZoomTransport } from "../zoom/transport.js";

const RAW_TRANSCRIPT =
  "Maya Patel: approve the pilot discount. Jordan Reed: I will send the follow-up.";
const RAW_TOPIC = "Acme Renewal Call";
const RAW_HOST_EMAIL = "maya.patel@example.invalid";
const SPEAKER_A = "speaker:maya-patel";
const SPEAKER_B = "speaker:jordan-reed";

function fixtureClient(): ZoomClient {
  return {
    async listTranscripts() {
      return ok({
        items: [
          {
            externalId: "meeting-uuid-1:transcript-file-1",
            occurredAt: new Date("2026-05-04T18:30:00.000Z"),
            rawText: `${RAW_TOPIC}\n${RAW_TRANSCRIPT}\nHost: ${RAW_HOST_EMAIL}`,
            participantHandles: [SPEAKER_A, SPEAKER_B],
            permalink: "https://zoom.us/rec/share/synthetic-meeting-1",
          },
        ],
        nextCursor: "2026-05-04T18:30:00.000Z",
      });
    },
    async ping() {
      return ok("zoom-token-valid");
    },
  };
}

const synthesize = () =>
  "Meeting produced a pricing decision and one follow-up owner.";

runConnectorContractTests({
  makeConnector: () => new ZoomConnector({ client: fixtureClient(), synthesize }),
  expect: { connectorId: "zoom", reads: ["meeting.transcript"], actions: [] },
  reads: [
    {
      name: "recent cloud recording transcripts",
      query: { kind: "meeting.transcript", workspaceId: "w1", providerAccountId: "a1" },
      knownForbiddenStrings: [
        "Maya Patel",
        "Jordan Reed",
        RAW_TOPIC,
        RAW_HOST_EMAIL,
        SPEAKER_A,
        SPEAKER_B,
        RAW_TRANSCRIPT,
      ],
      minRecords: 1,
    },
  ],
  negativePrivacyCases: [
    {
      name: "transcript text leaked into derived",
      records: [
        {
          connectorId: "zoom",
          kind: "meeting.transcript",
          derived: RAW_TRANSCRIPT,
          breadcrumb: {
            provider: "ZOOM",
            externalId: "meeting-uuid-1:transcript-file-1",
            permalink: "https://zoom.us/rec/share/synthetic-meeting-1",
          },
          occurredAt: null,
          rawChunks: [],
        },
      ],
      expectRule: "VERBATIM_LEAK",
      knownForbiddenStrings: [RAW_TRANSCRIPT],
    },
  ],
});

describe("ZoomConnector governed-raw rawChunks", () => {
  it("emits the diarized transcript as durable rawChunks, contiguous and reconstructable", async () => {
    const connector = new ZoomConnector({ client: fixtureClient(), synthesize });
    const result = await connector.read({
      kind: "meeting.transcript",
      workspaceId: "w1",
      providerAccountId: "a1",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0];
    expect(record).toBeDefined();
    if (!record) return;

    const { rawChunks, ...nonRaw } = record;
    expect(rawChunks).toBeDefined();
    expect(rawChunks!.length).toBeGreaterThanOrEqual(1);

    // The diarized transcript turns and the meeting topic are recoverable from the durable substrate.
    const reconstructed = rawChunks!.map((c) => c.text).join("");
    expect(reconstructed).toContain(RAW_TRANSCRIPT);
    expect(reconstructed).toContain(RAW_TOPIC);

    // seq is contiguous from 0.
    rawChunks!.forEach((c, i) => expect(c.seq).toBe(i));

    // Negative: nothing raw (transcript / topic / host email / speaker handles) leaks outside rawChunks.
    const nonRawJson = JSON.stringify(nonRaw);
    expect(nonRawJson).not.toContain(RAW_TRANSCRIPT);
    expect(nonRawJson).not.toContain(RAW_TOPIC);
    expect(nonRawJson).not.toContain(RAW_HOST_EMAIL);
    expect(nonRawJson).not.toContain(SPEAKER_A);
    expect(nonRawJson).not.toContain(SPEAKER_B);

    // The strong control: the privacy lint stays green on the real record with all raw values declared
    // forbidden (it exempts the rawChunks subtree), proving raw is confined to the governed carrier.
    expect(
      lintLakeRecords([record], {
        knownForbiddenStrings: [
          RAW_TRANSCRIPT,
          RAW_TOPIC,
          RAW_HOST_EMAIL,
          SPEAKER_A,
          SPEAKER_B,
        ],
      }),
    ).toHaveLength(0);
  });

  it("emits an empty rawChunks array when the transcript is empty", async () => {
    const emptyClient: ZoomClient = {
      async listTranscripts() {
        return ok({
          items: [
            {
              externalId: "meeting-empty",
              occurredAt: new Date("2026-05-04T18:30:00.000Z"),
              rawText: "   \n  ",
              participantHandles: [],
              permalink: "https://zoom.us/rec/share/empty",
            },
          ],
        });
      },
      async ping() {
        return ok("zoom-token-valid");
      },
    };
    const connector = new ZoomConnector({ client: emptyClient, synthesize });
    const result = await connector.read({
      kind: "meeting.transcript",
      workspaceId: "w1",
      providerAccountId: "a1",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0];
    expect(record).toBeDefined();
    if (!record) return;
    // No durable raw to carry, so rawChunks is an empty array (the field is always present now).
    expect(record.rawChunks).toEqual([]);
  });
});

describe("ZoomConnector governed-raw negative control", () => {
  it("the rawChunks assertion would fail if raw were emitted on a NON-rawChunks field", () => {
    // Trip-wire: prove the leak detector is real, not tautological. A record that (incorrectly) places
    // the raw transcript on `derived` must be caught by the privacy lint as a VERBATIM_LEAK.
    const leaky: LakeRecord = {
      connectorId: "zoom",
      kind: "meeting.transcript",
      derived: `summary including the raw line: ${RAW_TRANSCRIPT}`,
      breadcrumb: {
        provider: "ZOOM",
        externalId: "meeting-uuid-1",
      },
      occurredAt: null,
      rawChunks: [],
    };
    const violations = lintLakeRecords([leaky], {
      knownForbiddenStrings: [RAW_TRANSCRIPT],
    });
    expect(violations.length).toBeGreaterThanOrEqual(1);
    expect(violations.some((v) => v.rule === "VERBATIM_LEAK")).toBe(true);
  });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("createZoomTransport", () => {
  it("lists recordings, downloads VTT transcripts, and returns raw transcript text for windowing", async () => {
    const requests: string[] = [];
    const fetcher = (async (url: string, init?: RequestInit) => {
      requests.push(url);
      expect(init?.headers).toMatchObject({ authorization: "Bearer access-token" });
      if (url.startsWith("https://api.zoom.us/v2/users/me/recordings")) {
        expect(url).toContain("from=2026-05-01");
        return jsonResponse({
          meetings: [
            {
              uuid: "meeting-uuid-transport",
              topic: "Revenue Sync",
              start_time: "2026-05-04T18:00:00Z",
              share_url: "https://zoom.us/rec/share/transport?pwd=secret#view",
              recording_files: [
                {
                  id: "file-1",
                  file_type: "TRANSCRIPT",
                  recording_type: "audio_transcript",
                },
              ],
            },
          ],
        });
      }
      if (url === "https://api.zoom.us/v2/meetings/meeting-uuid-transport/transcript") {
        return jsonResponse({
          meeting_id: "meeting-uuid-transport",
          host_id: "host-42",
          transcript_created_time: "2026-05-04T18:10:00Z",
          can_download: true,
          download_url: "https://api.zoom.us/rec/meeting/transcript/download/synthetic",
        });
      }
      if (url === "https://api.zoom.us/rec/meeting/transcript/download/synthetic") {
        return new Response(
          "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n<v Alice Example>Approved follow-up.\n",
          { status: 200 },
        );
      }
      return jsonResponse({ error: "unexpected" }, 404);
    }) as unknown as typeof fetch;

    const client = createZoomTransport({
      getAccessToken: async () => ok("access-token"),
      fetcher,
    });

    const result = await client.listTranscripts({
      window: { after: new Date("2026-05-01T00:00:00Z") },
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.nextCursor).toMatch(/^zoom:v1:/);
      expect(result.data.items).toHaveLength(1);
      expect(result.data.items[0]).toMatchObject({
        externalId: "meeting-uuid-transport",
        permalink: "https://zoom.us/rec/share/transport",
        participantHandles: ["speaker:Alice Example", "host-42"],
      });
      expect(result.data.items[0]?.rawText).toContain("Revenue Sync");
      expect(result.data.items[0]?.rawText).toContain("Approved follow-up.");
    }
    expect(requests).toHaveLength(3);
  });

  it("rejects transcript download URLs outside Zoom hosts", async () => {
    const fetcher = (async (url: string) => {
      if (url.startsWith("https://api.zoom.us/v2/users/me/recordings")) {
        return jsonResponse({
          meetings: [
            {
              uuid: "meeting-uuid-bad-url",
              recording_files: [{ file_type: "TRANSCRIPT" }],
            },
          ],
        });
      }
      if (url === "https://api.zoom.us/v2/meetings/meeting-uuid-bad-url/transcript") {
        return jsonResponse({
          can_download: true,
          download_url: "https://example.invalid/rec/download/bad",
        });
      }
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;

    const client = createZoomTransport({
      getAccessToken: async () => ok("access-token"),
      fetcher,
    });

    const result = await client.listTranscripts({});

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("ZOOM_DOWNLOAD_URL_REJECTED");
  });

  it("filters transcripts at or before the exact lower bound from window.after", async () => {
    const fetcher = lowerBoundFetcher();
    const client = createZoomTransport({
      getAccessToken: async () => ok("access-token"),
      fetcher,
    });

    const result = await client.listTranscripts({
      window: { after: new Date("2026-05-04T12:00:00Z") },
    });

    expect(result.ok).toBe(true);
    expect(result.ok && result.data.items.map((item) => item.externalId)).toEqual([
      "meeting-after-bound",
    ]);
  });

  it("filters transcripts at or before the exact lower bound from legacy ISO cursors", async () => {
    const fetcher = lowerBoundFetcher();
    const client = createZoomTransport({
      getAccessToken: async () => ok("access-token"),
      fetcher,
    });

    const result = await client.listTranscripts({
      window: { sinceCursor: "2026-05-04T12:00:00.000Z" },
    });

    expect(result.ok).toBe(true);
    expect(result.ok && result.data.items.map((item) => item.externalId)).toEqual([
      "meeting-after-bound",
    ]);
  });

  it("advances within one recording date when the read limit caps a batch", async () => {
    const transcriptReads: string[] = [];
    const fetcher = (async (url: string) => {
      if (url.startsWith("https://api.zoom.us/v2/users/me/recordings")) {
        return jsonResponse({
          meetings: [
            {
              uuid: "meeting-same-day-1",
              start_time: "2026-05-04T17:00:00Z",
              recording_files: [{ file_type: "TRANSCRIPT" }],
            },
            {
              uuid: "meeting-same-day-2",
              start_time: "2026-05-04T18:00:00Z",
              recording_files: [{ file_type: "TRANSCRIPT" }],
            },
          ],
        });
      }
      if (url.startsWith("https://api.zoom.us/v2/meetings/")) {
        transcriptReads.push(url);
        const id = url.includes("/meetings/meeting-same-day-1/")
          ? "meeting-same-day-1"
          : "meeting-same-day-2";
        return jsonResponse({
          meeting_id: id,
          transcript_created_time:
            id === "meeting-same-day-1"
              ? "2026-05-04T17:10:00Z"
              : "2026-05-04T18:10:00Z",
          can_download: true,
          download_url: `https://api.zoom.us/rec/download/${id}`,
        });
      }
      if (url.startsWith("https://api.zoom.us/rec/download/")) {
        return new Response("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n<v Speaker>Done.\n");
      }
      return jsonResponse({ error: "unexpected" }, 404);
    }) as unknown as typeof fetch;

    const client = createZoomTransport({
      getAccessToken: async () => ok("access-token"),
      fetcher,
    });

    const first = await client.listTranscripts({
      window: { after: new Date("2026-05-04T00:00:00Z"), limit: 1 },
    });
    expect(first.ok).toBe(true);
    expect(first.ok && first.data.items.map((item) => item.externalId)).toEqual([
      "meeting-same-day-1",
    ]);

    const second = await client.listTranscripts({
      window: {
        sinceCursor: first.ok ? first.data.nextCursor : undefined,
        limit: 1,
      },
    });
    expect(second.ok).toBe(true);
    expect(second.ok && second.data.items.map((item) => item.externalId)).toEqual([
      "meeting-same-day-2",
    ]);
    expect(transcriptReads.map((url) => url.match(/meetings\/([^/]+)\/transcript/)?.[1])).toEqual([
      "meeting-same-day-1",
      "meeting-same-day-2",
    ]);
  });
});

function lowerBoundFetcher(): typeof fetch {
  return (async (url: string) => {
    if (url.startsWith("https://api.zoom.us/v2/users/me/recordings")) {
      return jsonResponse({
        meetings: [
          {
            uuid: "meeting-before-bound",
            start_time: "2026-05-04T11:00:00Z",
            recording_files: [{ file_type: "TRANSCRIPT" }],
          },
          {
            uuid: "meeting-after-bound",
            start_time: "2026-05-04T12:10:00Z",
            recording_files: [{ file_type: "TRANSCRIPT" }],
          },
        ],
      });
    }
    if (url.startsWith("https://api.zoom.us/v2/meetings/")) {
      const id = url.includes("/meetings/meeting-before-bound/")
        ? "meeting-before-bound"
        : "meeting-after-bound";
      return jsonResponse({
        meeting_id: id,
        transcript_created_time:
          id === "meeting-before-bound"
            ? "2026-05-04T11:50:00Z"
            : "2026-05-04T12:10:00Z",
        can_download: true,
        download_url: `https://api.zoom.us/rec/download/${id}`,
      });
    }
    if (url.startsWith("https://api.zoom.us/rec/download/")) {
      return new Response("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n<v Speaker>Done.\n");
    }
    return jsonResponse({ error: "unexpected" }, 404);
  }) as unknown as typeof fetch;
}
