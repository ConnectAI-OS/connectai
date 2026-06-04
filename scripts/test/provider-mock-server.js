#!/usr/bin/env node
/**
 * Mock provider API server (the Stripe-mock pattern, applied to DATA SOURCES).
 *
 * Point the connector base-URL override envs at this server and the REAL connectors
 * hit it with zero connector code changes:
 *   GMAIL_API_URL            -> <base>/gmail/v1
 *   GOOGLE_CALENDAR_API_URL  -> <base>/calendar/v3
 *   GRANOLA_API_URL          -> <base>/granola/v1
 *   GOOGLE_OAUTH_TOKEN_URL   -> <base>/oauth2/token
 *
 * It binds an OS-assigned port and writes that port to stdout, exactly like
 * scripts/test/stripe-mock-server.js, so the parent harness captures it and sets the
 * envs accordingly. Fixtures live in scripts/test/mock-fixtures/*.js (one module per
 * provider) so each provider's canned payloads can be filled independently.
 *
 * STATUS: Gmail is FULLY implemented (real raw payloads through the genuine transport).
 * Calendar / Granola routes are present but return 501 not-implemented until their
 * fixtures are filled (clear fan-out seams). OAuth token exchange is implemented (tiny,
 * and the dev:stack / Strategy-A variant needs it).
 *
 * ---------------------------------------------------------------------------------
 * CONTRACT (response JSON shapes the REAL transport parsers expect). Read the parsers
 * before changing a shape:
 *
 *   GMAIL (packages/connections/src/gmail/search.ts + thread.ts):
 *     GET  /gmail/v1/users/me/threads?q=<query>
 *          -> { threads: [ { id } ] }
 *     GET  /gmail/v1/users/me/threads/:id?format=full
 *          -> { id, messages: [ { id, threadId,
 *                                 internalDate: "<epoch-ms-string>",
 *                                 labelIds: ["INBOX"]|["SENT"|...],
 *                                 payload: { headers: [ { name, value } ],
 *                                            body: { data: "<base64url-utf8>" },
 *                                            parts?: [ ...nested payloads ] } } ] }
 *          (direction: a message with "SENT" in labelIds is OUTBOUND, else INBOUND;
 *           the parser requires a From/To/Cc/Bcc header carrying the account address or
 *           it DROPS the thread.)
 *     GET  /gmail/v1/users/me/history?startHistoryId=<id>[&pageToken]
 *          -> { history: [ { messagesAdded: [ { message: { threadId } } ] } ], historyId }
 *          (404/410 means startHistoryId pruned -> full re-sync.)
 *     GET  /gmail/v1/users/me/profile
 *          -> { historyId }
 *
 *   CALENDAR (packages/connections/src/connectors/calendar/transport.ts):
 *     GET  /calendar/v3/calendars/:calendarId/events?singleEvents=true&orderBy=startTime&maxResults=250[&timeMin&timeMax&pageToken]
 *          -> { items: [ { id, summary, description, htmlLink,
 *                          start: { dateTime|date }, end: { dateTime|date },
 *                          attendees: [ { email, displayName, responseStatus } ] } ],
 *               nextPageToken? }
 *     POST /calendar/v3/calendars/:calendarId/events  -> inserted-event echo (act path)
 *
 *   GRANOLA (packages/connections/src/connectors/granola/transport.ts):
 *     GET  /granola/v1/notes?[created_after=<iso>&cursor=<opaque>]
 *          -> { notes: [ { id, ... } ], nextCursor? }   (or a bare array)
 *     GET  /granola/v1/notes/:id?include=transcript
 *          -> the note + summary + verbatim transcript (rawText) for synthesize-and-discard.
 *
 *   OAUTH (packages/connections/src/oauth/refresh.ts):
 *     POST /oauth2/token  (x-www-form-urlencoded, grant_type=refresh_token)
 *          -> { access_token, expires_in, scope, token_type }
 * ---------------------------------------------------------------------------------
 *
 * No em dashes (CLAUDE.md).
 */
const http = require("node:http");
const path = require("node:path");

// Per-provider fixture modules (the fan-out seam). Each owns its provider's canned payloads.
const gmail = require(path.join(__dirname, "mock-fixtures", "gmail.js"));
const calendar = require(path.join(__dirname, "mock-fixtures", "calendar.js"));
const granola = require(path.join(__dirname, "mock-fixtures", "granola.js"));
const oauth = require(path.join(__dirname, "mock-fixtures", "oauth.js"));

function sendJson(res, statusCode, body) {
  res.writeHead(statusCode, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function notImplemented(res, what) {
  sendJson(res, 501, {
    error: { code: "NOT_IMPLEMENTED", message: `${what} is not implemented in the mock yet` },
  });
}

function readBody(req, onDone) {
  let raw = "";
  req.on("data", (c) => (raw += String(c)));
  req.on("end", () => onDone(raw));
}

const LOG = process.env.PROVIDER_MOCK_LOG === "1";
function log(...args) {
  if (LOG) process.stderr.write(`[provider-mock] ${args.join(" ")}\n`);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = url.pathname;
  const method = req.method;
  log(method, pathname);

  if (method === "GET" && pathname === "/health") {
    sendJson(res, 200, { ok: true });
    return;
  }

  // ---- GMAIL (fully implemented) ----------------------------------------------------
  if (pathname.startsWith("/gmail/v1/")) {
    // GET /gmail/v1/users/me/threads  (threads list / search)
    if (method === "GET" && pathname === "/gmail/v1/users/me/threads") {
      sendJson(res, 200, gmail.threadsListResponse());
      return;
    }
    // GET /gmail/v1/users/me/threads/:id  (full thread)
    const threadMatch = pathname.match(/^\/gmail\/v1\/users\/me\/threads\/([^/]+)$/);
    if (method === "GET" && threadMatch) {
      const threadId = decodeURIComponent(threadMatch[1]);
      const body = gmail.threadResponse(threadId);
      if (!body) {
        sendJson(res, 404, { error: { code: 404, message: `No mock thread ${threadId}` } });
        return;
      }
      sendJson(res, 200, body);
      return;
    }
    // GET /gmail/v1/users/me/history  (incremental delta)
    if (method === "GET" && pathname === "/gmail/v1/users/me/history") {
      sendJson(res, 200, gmail.historyResponse());
      return;
    }
    // GET /gmail/v1/users/me/profile  (historyId watermark)
    if (method === "GET" && pathname === "/gmail/v1/users/me/profile") {
      sendJson(res, 200, gmail.profileResponse());
      return;
    }
    sendJson(res, 404, { error: { code: 404, message: `Unmocked Gmail route ${method} ${pathname}` } });
    return;
  }

  // ---- CALENDAR (WP1b: implemented) -------------------------------------------------
  if (pathname.startsWith("/calendar/v3/")) {
    const eventsMatch = pathname.match(/^\/calendar\/v3\/calendars\/([^/]+)\/events$/);
    if (method === "GET" && eventsMatch) {
      const items = calendar.eventsListResponse();
      if (!items || (Array.isArray(items.items) && items.items.length === 0)) {
        notImplemented(res, "Calendar events.list");
        return;
      }
      sendJson(res, 200, items);
      return;
    }
    if (method === "POST" && eventsMatch) {
      // events.insert (act path): echo the inserted event with a server-assigned id.
      readBody(req, (raw) => {
        let event = {};
        try {
          event = raw ? JSON.parse(raw) : {};
        } catch {
          /* tolerate a malformed body in the mock */
        }
        sendJson(res, 200, calendar.eventInsertResponse(event));
      });
      return;
    }
    notImplemented(res, `Calendar route ${method} ${pathname}`);
    return;
  }

  // ---- GRANOLA (WP1c: implemented) --------------------------------------------------
  if (pathname.startsWith("/granola/v1/")) {
    // GET /granola/v1/notes (the list page, also the ?limit=1 ping). Same pathname for both;
    // the parser only inspects res.ok for ping and page.data.notes for the list drain.
    if (method === "GET" && pathname === "/granola/v1/notes") {
      const list = granola.notesListResponse();
      const empty = !list || (Array.isArray(list.notes) && list.notes.length === 0);
      if (empty) {
        notImplemented(res, "Granola notes.list");
        return;
      }
      sendJson(res, 200, list);
      return;
    }
    const noteMatch = pathname.match(/^\/granola\/v1\/notes\/([^/]+)$/);
    if (method === "GET" && noteMatch) {
      const note = granola.noteResponse(decodeURIComponent(noteMatch[1]));
      if (!note) {
        notImplemented(res, "Granola notes.get");
        return;
      }
      sendJson(res, 200, note);
      return;
    }
    notImplemented(res, `Granola route ${method} ${pathname}`);
    return;
  }

  // ---- OAUTH token exchange (implemented; Strategy-A / dev:stack variant) ------------
  if (method === "POST" && pathname === "/oauth2/token") {
    readBody(req, () => {
      sendJson(res, 200, oauth.tokenResponse());
    });
    return;
  }

  sendJson(res, 404, { error: { code: 404, message: `Unmocked route: ${method} ${pathname}` } });
});

const LISTEN_PORT = process.env.PROVIDER_MOCK_PORT
  ? parseInt(process.env.PROVIDER_MOCK_PORT, 10)
  : 0;
server.listen(LISTEN_PORT, "127.0.0.1", () => {
  const { port } = server.address();
  process.stdout.write(`${port}\n`);
});
