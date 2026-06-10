import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ok } from "@connectai/result";
import { createMicrosoft365Transport } from "../microsoft-365/transport.js";

const GRAPH = "https://graph.test/v1.0";

// A SAS download URL that carries a token in its query string. The transport must use it to fetch
// document body text, but it must NEVER appear in any returned field (rawText, permalink, handles).
const SAS_TOKEN = "sv=2099-01-01&sig=SECRETSASSIGNATURE&se=2099";
const SAS_URL = `https://contoso-my.sharepoint.com/personal/download.aspx?${SAS_TOKEN}`;
const DOC_BODY_TEXT = "Renewal recovery owner is Diego Rivera per the success plan.";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function textResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": "text/plain" } });
}

function makeTransport(
  routes: (parsed: URL, init?: RequestInit) => Response | undefined,
  recorder?: Array<{ url: string; auth: string | null }>,
) {
  const fetcher = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const parsed = new URL(String(url));
    recorder?.push({
      url: parsed.toString(),
      auth: (init?.headers as Record<string, string> | undefined)?.authorization ?? null,
    });
    const res = routes(parsed, init);
    if (!res) throw new Error(`unexpected request ${parsed.toString()}`);
    return res;
  }) as unknown as typeof fetch;

  const transport = createMicrosoft365Transport({
    getAccessToken: async () => ok("graph-access-token"),
    fetcher,
  });
  return { transport, fetcher };
}

beforeEach(() => {
  process.env["MICROSOFT_GRAPH_URL"] = GRAPH;
});
afterEach(() => {
  delete process.env["MICROSOFT_GRAPH_URL"];
  vi.restoreAllMocks();
});

describe("createMicrosoft365Transport.healthCheck", () => {
  it("returns the user id on /me 200", async () => {
    const { transport } = makeTransport((p) =>
      p.pathname.endsWith("/me") ? jsonResponse({ id: "user-123" }) : undefined,
    );
    const res = await transport.healthCheck();
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data).toBe("user-123");
  });

  it("maps 401 to a reauth-class error code", async () => {
    const { transport } = makeTransport((p) =>
      p.pathname.endsWith("/me") ? jsonResponse({ error: "x" }, 401) : undefined,
    );
    const res = await transport.healthCheck();
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("MICROSOFT_365_UNAUTHORIZED");
  });

  it("maps 403 to a reauth-class error code", async () => {
    const { transport } = makeTransport((p) =>
      p.pathname.endsWith("/me") ? jsonResponse({ error: "x" }, 403) : undefined,
    );
    const res = await transport.healthCheck();
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("MICROSOFT_365_FORBIDDEN");
  });

  it("maps 5xx to a provider error code", async () => {
    const { transport } = makeTransport((p) =>
      p.pathname.endsWith("/me") ? jsonResponse({ error: "x" }, 503) : undefined,
    );
    const res = await transport.healthCheck();
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("MICROSOFT_365_PROVIDER_ERROR");
  });
});

describe("createMicrosoft365Transport.listMailThreads", () => {
  it("groups messages by conversationId, assembles rawText, and sends a bearer token", async () => {
    const recorder: Array<{ url: string; auth: string | null }> = [];
    const { transport } = makeTransport((p) => {
      if (p.pathname.endsWith("/me/messages")) {
        return jsonResponse({
          value: [
            {
              id: "m1",
              conversationId: "conv-A",
              subject: "Renewal risk",
              receivedDateTime: "2026-06-04T15:00:00Z",
              from: { emailAddress: { address: "adele@northwind.example", name: "Adele" } },
              toRecipients: [
                { emailAddress: { address: "me@connectai.example", name: "Me" } },
              ],
              ccRecipients: [],
              webLink: "https://outlook.office.com/mail/id/m1?token=should-be-stripped",
              body: { contentType: "html", content: "<p>Account may <b>churn</b>.</p>" },
            },
            {
              id: "m2",
              conversationId: "conv-A",
              subject: "RE: Renewal risk",
              receivedDateTime: "2026-06-04T16:00:00Z",
              from: { emailAddress: { address: "diego@connectai.example" } },
              toRecipients: [],
              ccRecipients: [],
              webLink: "https://outlook.office.com/mail/id/m2",
              body: { contentType: "text", content: "Will respond by Friday." },
            },
          ],
        });
      }
      return undefined;
    }, recorder);

    const res = await transport.listMailThreads({});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.items).toHaveLength(1);
    const thread = res.data.items[0]!;
    expect(thread.externalId).toBe("conv-A");
    expect(thread.messageCount).toBe(2);
    expect(thread.rawText).toContain("Account may churn"); // HTML stripped
    expect(thread.rawText).toContain("Will respond by Friday.");
    expect(thread.participantHandles).toContain("adele@northwind.example");
    expect(thread.participantHandles).toContain("diego@connectai.example");
    // permalink is the token-free webLink (query stripped).
    expect(thread.permalink).toBe("https://outlook.office.com/mail/id/m2");
    expect(thread.permalink).not.toContain("token=should-be-stripped");
    // occurredAt advances to the latest message and the cursor watermark matches it.
    expect(thread.occurredAt?.toISOString()).toBe("2026-06-04T16:00:00.000Z");
    expect(res.data.nextCursor).toBe("2026-06-04T16:00:00.000Z");
    // auth header carried.
    expect(recorder[0]!.auth).toBe("Bearer graph-access-token");
  });

  it("paginates via @odata.nextLink", async () => {
    const { transport } = makeTransport((p) => {
      if (p.pathname.endsWith("/me/messages") && !p.searchParams.get("page")) {
        return jsonResponse({
          "@odata.nextLink": `${GRAPH}/me/messages?page=2`,
          value: [
            {
              id: "m1",
              conversationId: "conv-1",
              subject: "A",
              receivedDateTime: "2026-06-04T10:00:00Z",
              from: { emailAddress: { address: "a@x.example" } },
              body: { contentType: "text", content: "first" },
            },
          ],
        });
      }
      if (p.searchParams.get("page") === "2") {
        return jsonResponse({
          value: [
            {
              id: "m2",
              conversationId: "conv-2",
              subject: "B",
              receivedDateTime: "2026-06-04T11:00:00Z",
              from: { emailAddress: { address: "b@x.example" } },
              body: { contentType: "text", content: "second" },
            },
          ],
        });
      }
      return undefined;
    });

    const res = await transport.listMailThreads({});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.items.map((i) => i.externalId).sort()).toEqual(["conv-1", "conv-2"]);
  });

  it("caps to the NEWEST threads and the watermark covers only the returned set (no thread skipped)", async () => {
    // Three conversations are emitted in an order that is NOT newest-first. `threads` is a Map in
    // this conversation-arrival order, so a raw slice would keep arbitrary threads. Here conv-old
    // and conv-mid arrive BEFORE conv-new, so a buggy `slice(0, cap)` over insertion order would
    // keep {conv-old, conv-mid} and DROP the newest conv-new, while advancing the watermark over the
    // FULL set (max = conv-new at 18:00). On the next incremental read with that 18:00 cursor as the
    // lower bound, the dropped-yet-newest conv-new and the returned conv-old/conv-mid (all <= 18:00)
    // would be permanently skipped: conv-new is lost forever. The fix sorts by `latest` desc, keeps
    // the newest `cap`, and advances the watermark over ONLY the returned set.
    const { transport } = makeTransport((p) => {
      if (p.pathname.endsWith("/me/messages")) {
        return jsonResponse({
          value: [
            {
              id: "old",
              conversationId: "conv-old",
              subject: "old",
              receivedDateTime: "2026-06-04T06:00:00Z",
              from: { emailAddress: { address: "old@x.example" } },
              body: { contentType: "text", content: "old body" },
            },
            {
              id: "mid",
              conversationId: "conv-mid",
              subject: "mid",
              receivedDateTime: "2026-06-04T12:00:00Z",
              from: { emailAddress: { address: "mid@x.example" } },
              body: { contentType: "text", content: "mid body" },
            },
            {
              id: "new",
              conversationId: "conv-new",
              subject: "new",
              receivedDateTime: "2026-06-04T18:00:00Z",
              from: { emailAddress: { address: "new@x.example" } },
              body: { contentType: "text", content: "new body" },
            },
          ],
        });
      }
      return undefined;
    });

    // cap of 2, smaller than the 3 gathered conversations.
    const res = await transport.listMailThreads({ window: { limit: 2 } });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // (a) exactly `cap` threads returned.
    expect(res.data.items).toHaveLength(2);
    // (b) the returned threads are the NEWEST ones, newest-first (NOT the insertion-order slice,
    //     which would have kept conv-old/conv-mid and dropped the newest conv-new).
    expect(res.data.items.map((i) => i.externalId)).toEqual(["conv-new", "conv-mid"]);
    // (c) nextCursor covers ONLY the returned set: it equals the newest returned thread's watermark
    //     (= advance/max over the returned threads), and it is bounded by what was returned, so no
    //     returned thread sits above the cursor and the dropped thread (conv-old, the oldest) sits
    //     strictly below every returned one. Pre-fix the cursor was the global max AND the returned
    //     set was the wrong (insertion-order) threads, skipping the newest conv-new permanently.
    const returnedWatermarks = res.data.items
      .map((i) => i.occurredAt?.getTime() ?? 0)
      .sort((a, b) => a - b);
    const newestReturned = returnedWatermarks[returnedWatermarks.length - 1]!;
    expect(new Date(res.data.nextCursor!).getTime()).toBe(newestReturned);
    expect(res.data.nextCursor).toBe("2026-06-04T18:00:00.000Z");
    // The dropped thread (conv-old) is older than the oldest RETURNED thread, so the cap only ever
    // drops threads older than the returned set, never a newer one: nothing returnable is skipped.
    const oldestReturned = returnedWatermarks[0]!;
    expect(oldestReturned).toBeGreaterThan(new Date("2026-06-04T06:00:00Z").getTime());
  });

  it("filters by window lower bound (sinceCursor precedence)", async () => {
    const { transport } = makeTransport((p) => {
      if (p.pathname.endsWith("/me/messages")) {
        return jsonResponse({
          // ordered desc by receivedDateTime, like Graph $orderby.
          value: [
            {
              id: "new",
              conversationId: "conv-new",
              subject: "new",
              receivedDateTime: "2026-06-05T10:00:00Z",
              from: { emailAddress: { address: "a@x.example" } },
              body: { contentType: "text", content: "new body" },
            },
            {
              id: "old",
              conversationId: "conv-old",
              subject: "old",
              receivedDateTime: "2026-06-01T10:00:00Z",
              from: { emailAddress: { address: "b@x.example" } },
              body: { contentType: "text", content: "old body" },
            },
          ],
        });
      }
      return undefined;
    });

    const res = await transport.listMailThreads({
      window: {
        // sinceCursor takes precedence over `after` (which is older).
        sinceCursor: "2026-06-03T00:00:00.000Z",
        after: new Date("2026-01-01T00:00:00.000Z"),
      },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.items.map((i) => i.externalId)).toEqual(["conv-new"]);
  });
});

describe("createMicrosoft365Transport.listCalendarEvents", () => {
  it("assembles subject + body + location and organizer/attendee handles", async () => {
    const { transport } = makeTransport((p) => {
      if (p.pathname.endsWith("/me/events")) {
        return jsonResponse({
          value: [
            {
              id: "evt-1",
              subject: "Exec review",
              body: { contentType: "text", content: "Discuss renewal blockers." },
              location: { displayName: "Room 5" },
              start: { dateTime: "2026-06-10T09:00:00.0000000", timeZone: "UTC" },
              lastModifiedDateTime: "2026-06-09T12:00:00Z",
              organizer: { emailAddress: { address: "boss@connectai.example" } },
              attendees: [
                { emailAddress: { address: "adele@northwind.example" } },
                { emailAddress: { address: "diego@connectai.example" } },
              ],
              webLink: "https://outlook.office.com/calendar/item/evt-1?x=secret",
            },
          ],
        });
      }
      return undefined;
    });

    const res = await transport.listCalendarEvents({});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const ev = res.data.items[0]!;
    expect(ev.rawText).toContain("Exec review");
    expect(ev.rawText).toContain("Discuss renewal blockers.");
    expect(ev.rawText).toContain("Room 5");
    expect(ev.participantHandles).toEqual(
      expect.arrayContaining([
        "boss@connectai.example",
        "adele@northwind.example",
        "diego@connectai.example",
      ]),
    );
    expect(ev.permalink).toBe("https://outlook.office.com/calendar/item/evt-1");
    expect(res.data.nextCursor).toBeDefined();
  });
});

describe("createMicrosoft365Transport.listDocuments", () => {
  it("builds rawText from name + path + downloaded text, and NEVER leaks the SAS downloadUrl", async () => {
    const recorder: Array<{ url: string; auth: string | null }> = [];
    const { transport } = makeTransport((p) => {
      if (p.pathname.endsWith("/me/drive/root/delta")) {
        return jsonResponse({
          "@odata.deltaLink": `${GRAPH}/me/drive/root/delta?token=drive-delta-1`,
          value: [
            {
              id: "drive-1",
              name: "Northwind Success Plan.docx",
              webUrl: "https://contoso.sharepoint.com/docs/plan?web=1",
              lastModifiedDateTime: "2026-06-08T08:00:00Z",
              file: {
                mimeType:
                  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              },
              parentReference: { path: "/drive/root:/Customers/Northwind" },
              "@microsoft.graph.downloadUrl": SAS_URL,
            },
            {
              // a folder (no file facet) is skipped
              id: "folder-1",
              name: "Customers",
              folder: { childCount: 3 },
            },
          ],
        });
      }
      // the SAS download fetch (no auth header expected; the URL is pre-authenticated)
      if (p.hostname === "contoso-my.sharepoint.com") {
        return textResponse(DOC_BODY_TEXT);
      }
      return undefined;
    }, recorder);

    const res = await transport.listDocuments({});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.items).toHaveLength(1);
    const doc = res.data.items[0]!;
    expect(doc.rawText).toContain("Northwind Success Plan.docx");
    expect(doc.rawText).toContain("/drive/root:/Customers/Northwind");
    expect(doc.rawText).toContain(DOC_BODY_TEXT);
    // permalink is the token-free webUrl (query stripped).
    expect(doc.permalink).toBe("https://contoso.sharepoint.com/docs/plan");

    // CRITICAL: the SAS URL / token appears NOWHERE in any returned field.
    const serialized = JSON.stringify(res.data);
    expect(serialized).not.toContain(SAS_URL);
    expect(serialized).not.toContain("sig=SECRETSASSIGNATURE");
    expect(serialized).not.toContain(SAS_TOKEN);
    expect(doc.rawText).not.toContain("download.aspx");

    // The SAS URL WAS used transiently (fetched), but with no Authorization header.
    const sasReq = recorder.find((r) => r.url.includes("download.aspx"));
    expect(sasReq).toBeDefined();
    expect(sasReq!.auth).toBeNull();
    expect(res.data.nextCursor).toBe(`${GRAPH}/me/drive/root/delta?token=drive-delta-1`);
  });

  it("filters documents by window bounds", async () => {
    const { transport } = makeTransport((p) => {
      if (p.pathname.endsWith("/me/drive/root/delta")) {
        return jsonResponse({
          value: [
            {
              id: "old",
              name: "old.txt",
              webUrl: "https://contoso.sharepoint.com/old",
              lastModifiedDateTime: "2026-01-01T00:00:00Z",
              file: { mimeType: "text/plain" },
              parentReference: { path: "/p" },
              "@microsoft.graph.downloadUrl": "https://contoso-my.sharepoint.com/x?sig=a",
            },
            {
              id: "new",
              name: "new.txt",
              webUrl: "https://contoso.sharepoint.com/new",
              lastModifiedDateTime: "2026-06-08T00:00:00Z",
              file: { mimeType: "text/plain" },
              parentReference: { path: "/p" },
              "@microsoft.graph.downloadUrl": "https://contoso-my.sharepoint.com/y?sig=b",
            },
          ],
        });
      }
      if (p.hostname === "contoso-my.sharepoint.com") return textResponse("body");
      return undefined;
    });

    const res = await transport.listDocuments({
      window: { after: new Date("2026-06-01T00:00:00.000Z") },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.items.map((i) => i.externalId)).toEqual(["new"]);
  });

  it("uses a prior drive delta link for incremental document reads", async () => {
    const deltaLink = `${GRAPH}/me/drive/root/delta?token=prior`;
    const { transport } = makeTransport((p) => {
      expect(p.toString()).not.toContain("/me/drive/recent");
      if (p.toString() === deltaLink) {
        return jsonResponse({
          "@odata.deltaLink": `${GRAPH}/me/drive/root/delta?token=next`,
          value: [
            {
              id: "changed",
              name: "changed.txt",
              webUrl: "https://contoso.sharepoint.com/changed",
              lastModifiedDateTime: "2026-06-08T00:00:00Z",
              file: { mimeType: "text/plain" },
              parentReference: { path: "/drive/root:" },
              "@microsoft.graph.downloadUrl": "https://contoso-my.sharepoint.com/changed?sig=c",
            },
            {
              id: "deleted",
              deleted: {},
            },
          ],
        });
      }
      if (p.hostname === "contoso-my.sharepoint.com") return textResponse("changed body");
      return undefined;
    });

    const res = await transport.listDocuments({ window: { sinceCursor: deltaLink } });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.items.map((i) => i.externalId)).toEqual(["changed"]);
    expect(res.data.nextCursor).toBe(`${GRAPH}/me/drive/root/delta?token=next`);
  });
});

describe("createMicrosoft365Transport.listTeamsThreads", () => {
  it("joins chat message bodies and collects sender handles", async () => {
    const { transport } = makeTransport((p) => {
      if (p.pathname.endsWith("/me/chats")) {
        return jsonResponse({ value: [{ id: "chat-1" }] });
      }
      if (p.pathname.includes("/chats/chat-1/messages")) {
        expect(p.pathname).not.toContain("/me/chats/chat-1/messages");
        return jsonResponse({
          value: [
            {
              id: "msg-1",
              createdDateTime: "2026-06-04T10:00:00Z",
              from: { user: { id: "u-adele", displayName: "Adele" } },
              body: { contentType: "text", content: "Prep the mitigation plan." },
            },
            {
              id: "msg-2",
              createdDateTime: "2026-06-04T11:00:00Z",
              from: { user: { id: "u-diego", displayName: "Diego" } },
              body: { contentType: "html", content: "<p>On it.</p>" },
            },
          ],
        });
      }
      return undefined;
    });

    const res = await transport.listTeamsThreads({});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.items).toHaveLength(1);
    const thread = res.data.items[0]!;
    expect(thread.externalId).toBe("chat-1");
    expect(thread.rawText).toContain("Prep the mitigation plan.");
    expect(thread.rawText).toContain("On it."); // html stripped
    expect(thread.participantHandles).toEqual(
      expect.arrayContaining(["u-adele", "u-diego"]),
    );
    expect(thread.messageCount).toBe(2);
    expect(thread.permalink).toBe("https://teams.microsoft.com/l/chat/chat-1");
    expect(res.data.nextCursor).toBe("2026-06-04T11:00:00.000Z");
  });

  it("paginates the chats list via @odata.nextLink", async () => {
    const { transport } = makeTransport((p) => {
      if (p.pathname.endsWith("/me/chats") && !p.searchParams.get("page")) {
        return jsonResponse({
          "@odata.nextLink": `${GRAPH}/me/chats?page=2`,
          value: [{ id: "chat-1" }],
        });
      }
      if (p.pathname.endsWith("/me/chats") && p.searchParams.get("page") === "2") {
        return jsonResponse({ value: [{ id: "chat-2" }] });
      }
      if (p.pathname.includes("/messages")) {
        expect(p.pathname).not.toContain("/me/chats/");
        const chat = p.pathname.includes("chat-1") ? "chat-1" : "chat-2";
        return jsonResponse({
          value: [
            {
              id: `${chat}-m`,
              createdDateTime: "2026-06-04T10:00:00Z",
              from: { user: { id: "u" } },
              body: { contentType: "text", content: `body-${chat}` },
            },
          ],
        });
      }
      return undefined;
    });

    const res = await transport.listTeamsThreads({});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.items.map((i) => i.externalId).sort()).toEqual(["chat-1", "chat-2"]);
  });
});
