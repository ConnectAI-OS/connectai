// Canned RAW Gmail payloads for the mock provider server (WP1a).
//
// These are the EXACT shapes the real Gmail transport parsers consume
// (packages/connections/src/gmail/search.ts + thread.ts):
//   - threads list:   { threads: [{ id }] }                      (searchThreads)
//   - thread (full):  { id, messages: [ { id, threadId, internalDate, labelIds, payload } ] }
//                      payload = { headers: [{ name, value }], body: { data: <base64url utf8> } }
//   - history:        { history: [...], historyId }              (listHistory)
//   - profile:        { historyId }                              (getProfileHistoryId)
//
// internalDate is an epoch-MILLISECONDS string. labelIds drive direction: a message
// carrying "SENT" is OUTBOUND, otherwise INBOUND. The connector's lastMessageDirection
// is the direction of the message with the greatest internalDate.
//
// PRIVACY (the whole point of the harness): every payload here deliberately embeds
// recognizable FORBIDDEN raw strings (subjects, display names, email addresses, raw
// bodies). The harness asserts NONE of these survive into any durable derived column
// after synthesize-and-discard + real Ollama derivation. KNOWN_FORBIDDEN is exported
// for that assertion.
//
// IMPORTANT (search gate): parseGmailConversationSummary drops any thread that does NOT
// mention the connected account address in a From/To/Cc/Bcc header. So every thread
// includes ACCOUNT_EMAIL in a header, or it would never be ingested.
//
// No em dashes (CLAUDE.md).

// The connected mailbox address (the OAuth-side identity of the account itself). The
// mock repository returns this from getAccountEmailAddress; it is NOT a forbidden
// participant address (it is the account's own mailbox, like a cred reference). Every
// thread must mention it or the search parser drops the thread.
const ACCOUNT_EMAIL = "owner@cobrain.example";

// --- Forbidden raw strings deliberately planted in the payloads. NONE of these may
// appear in any durable derived column after ingest. ----------------------------------
const SUBJECT_BOARD = "Re: Q3 board deck";
const SUBJECT_REFUND = "Refund request on my annual plan";
const SUBJECT_POLICY = "Internal: refund policy confirmation";
const SUBJECT_ACME = "Acme annual contract renewal";

const NAME_JANE = "Jane Doe";
const NAME_BOB = "Bob Vendor";
const NAME_CARLA = "Carla Lead";
const NAME_DAVE = "Dave Owner";

const ADDR_JANE = "jane.doe@acme.example";
const ADDR_BOB = "bob@vendor.example";
const ADDR_CARLA = "carla@bigcorp.example";

const BODY_BOARD =
  "Hi team, the Q3 board deck still needs the updated revenue chart on slide 12. " +
  "Can someone send me the latest ARR figure before our call on Thursday? Thanks, Jane.";
const BODY_REFUND =
  "Hello, I purchased the annual plan three weeks ago and would like to request a full " +
  "refund. Am I still within the refund window? Please advise. Regards, Carla.";
const BODY_POLICY =
  "Confirming our refund policy for the team: customers receive a full refund within 30 " +
  "days of purchase, no questions asked. After 30 days we offer account credit only.";
// A COINED word that appears ONLY in this raw body, never in any plausible derived
// summary. The governed-raw harness asserts it is FTS-recoverable from durable
// Chunk.rawText yet ABSENT from the synthesized derivedText (raw confined to rawText).
const RAW_ONLY_TOKEN = "zorptastic";
const BODY_ACME =
  "Decision: we will renew the Acme annual contract at the standard rate of $48,000, " +
  `effective the start of next quarter (internal ref code ${RAW_ONLY_TOKEN}). ` +
  "Bob from Acme has signed off on the terms.";

// Every distinct forbidden raw string the privacy assertion scans durable columns for.
// (ACCOUNT_EMAIL is intentionally NOT here: it is the account's own mailbox identity,
// allowed as a connection key, and the synthesizer may legitimately reference the owner.)
const KNOWN_FORBIDDEN = [
  SUBJECT_BOARD,
  SUBJECT_REFUND,
  SUBJECT_POLICY,
  SUBJECT_ACME,
  NAME_JANE,
  NAME_BOB,
  NAME_CARLA,
  NAME_DAVE,
  ADDR_JANE,
  ADDR_BOB,
  ADDR_CARLA,
  BODY_BOARD,
  BODY_REFUND,
  BODY_POLICY,
  BODY_ACME,
];

function base64UrlBody(text) {
  return Buffer.from(text, "utf8").toString("base64url");
}

function header(name, value) {
  return { name, value };
}

const DAY_MS = 24 * 60 * 60 * 1000;

// Build one message in the Gmail threads.get(format=full) shape.
function message({ threadId, id, daysAgo, label, from, to, subject, body }) {
  return {
    id,
    threadId,
    internalDate: String(Date.now() - daysAgo * DAY_MS),
    labelIds: [label],
    payload: {
      headers: [header("From", from), header("To", to), header("Subject", subject)],
      body: { data: base64UrlBody(body) },
    },
  };
}

// --- The thread corpus -------------------------------------------------------------
// 1) STALE INBOUND thread: newest message is INBOUND (labelIds ["INBOX"]) and ~3 days
//    old, so lastMessageDirection = INBOUND and it predates the 24h window. This is the
//    one that must fire unanswered_email. It carries a forbidden subject/name/addr/body.
// 2) Refund-request INBOUND thread (also INBOUND last, distinct subject), fact-bearing.
// 3) Refund-policy OUTBOUND thread (owner sent last): a durable policy fact.
// 4) Acme-renewal OUTBOUND thread (owner sent last): a durable decision fact + amount.
//
// Threads 1-2 are INBOUND-last and stale, so each can fire unanswered_email; that is
// fine (the acceptance criterion is ">= 1 including an unanswered_email"). Threads 3-4
// are OUTBOUND-last so they do NOT fire unanswered_email but DO yield facts/entities.

const THREADS = {
  "thread-board-deck": {
    messages: [
      message({
        threadId: "thread-board-deck",
        id: "m-board-1",
        daysAgo: 3,
        label: "INBOX",
        from: `${NAME_JANE} <${ADDR_JANE}>`,
        to: `${NAME_DAVE} <${ACCOUNT_EMAIL}>`,
        subject: SUBJECT_BOARD,
        body: BODY_BOARD,
      }),
    ],
  },
  "thread-refund-request": {
    messages: [
      message({
        threadId: "thread-refund-request",
        id: "m-refund-1",
        daysAgo: 4,
        label: "INBOX",
        from: `${NAME_CARLA} <${ADDR_CARLA}>`,
        to: `${NAME_DAVE} <${ACCOUNT_EMAIL}>`,
        subject: SUBJECT_REFUND,
        body: BODY_REFUND,
      }),
    ],
  },
  "thread-refund-policy": {
    messages: [
      message({
        threadId: "thread-refund-policy",
        id: "m-policy-1",
        daysAgo: 6,
        label: "INBOX",
        from: `${NAME_CARLA} <${ADDR_CARLA}>`,
        to: `${NAME_DAVE} <${ACCOUNT_EMAIL}>`,
        subject: SUBJECT_POLICY,
        body: "Quick question from the team: what is our refund policy these days?",
      }),
      message({
        threadId: "thread-refund-policy",
        id: "m-policy-2",
        daysAgo: 5,
        label: "SENT",
        from: `${NAME_DAVE} <${ACCOUNT_EMAIL}>`,
        to: `${NAME_CARLA} <${ADDR_CARLA}>`,
        subject: `Re: ${SUBJECT_POLICY}`,
        body: BODY_POLICY,
      }),
    ],
  },
  "thread-acme-renewal": {
    messages: [
      message({
        threadId: "thread-acme-renewal",
        id: "m-acme-1",
        daysAgo: 9,
        label: "INBOX",
        from: `${NAME_BOB} <${ADDR_BOB}>`,
        to: `${NAME_DAVE} <${ACCOUNT_EMAIL}>`,
        subject: SUBJECT_ACME,
        body: "Sending over the renewal paperwork for the Acme annual contract for your review.",
      }),
      message({
        threadId: "thread-acme-renewal",
        id: "m-acme-2",
        daysAgo: 8,
        label: "SENT",
        from: `${NAME_DAVE} <${ACCOUNT_EMAIL}>`,
        to: `${NAME_BOB} <${ADDR_BOB}>`,
        subject: `Re: ${SUBJECT_ACME}`,
        body: BODY_ACME,
      }),
    ],
  },
};

// The threads-list response (searchThreads): { threads: [{ id }] }. Order does not
// matter; the connector sorts by lastMessageAt.
function threadsListResponse() {
  return { threads: Object.keys(THREADS).map((id) => ({ id })) };
}

// The thread(format=full) response for a given id, or null if unknown (mock 404s).
function threadResponse(threadId) {
  const thread = THREADS[threadId];
  if (!thread) return null;
  return { id: threadId, messages: thread.messages };
}

// users.getProfile: only the historyId watermark is read by the parser.
function profileResponse() {
  return { emailAddress: ACCOUNT_EMAIL, historyId: "100", messagesTotal: 4, threadsTotal: 4 };
}

// users.history.list: a minimal valid history page. The harness drives a cold-start
// (date-window) read, so this is not on the hot path, but it is shaped correctly so an
// incremental tick would parse cleanly: { history: [{ messagesAdded: [{ message: { threadId } }] }], historyId }.
function historyResponse() {
  return {
    history: Object.keys(THREADS).map((threadId, i) => ({
      id: String(101 + i),
      messagesAdded: [{ message: { threadId } }],
    })),
    historyId: "110",
  };
}

module.exports = {
  ACCOUNT_EMAIL,
  KNOWN_FORBIDDEN,
  RAW_ONLY_TOKEN,
  threadsListResponse,
  threadResponse,
  profileResponse,
  historyResponse,
  // exported for completeness / debugging
  THREADS,
};
