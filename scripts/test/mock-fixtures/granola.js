// Canned RAW Granola notes + transcripts for the mock provider server (WP1c).
//
// These are the EXACT shapes the real Granola transport parser consumes
// (packages/connections/src/connectors/granola/transport.ts):
//   GET /granola/v1/notes?[created_after=<iso>&cursor=<opaque>]
//     -> { notes: [ { id, created_at } ], hasMore?: boolean, cursor?: <opaque> }
//        (the parser also tolerates a bare array of notes)
//   GET /granola/v1/notes/:id?include=transcript
//     -> { summary: <string>, transcript: [ { text, speaker } ], created_at: <iso> }
//
// The transport joins each turn's `text` (transcript) plus `summary` into note.rawText, collects
// each turn's `speaker` into participantHandles (hashed-and-discarded), and the connector then
// synthesizes-and-discards: rawText feeds the local-model synthesizer + the one-way hash, then is
// dropped. None of the transcript text / speaker handles may reach a LakeRecord or any durable
// derived column.
//
// PRIVACY (the whole point of the harness): every transcript here deliberately embeds recognizable
// FORBIDDEN raw strings (verbatim transcript turns, speaker handles, the summary body). The harness
// asserts NONE of these survive into any durable derived column after synthesize-and-discard + real
// Ollama derivation. KNOWN_FORBIDDEN is exported for that assertion.
//
// The transcripts are shaped to yield derivable facts/decisions (a ship-date decision with an owner,
// a pricing decision) so Ollama extracts >= 1 BrainFact / entity / summary.
//
// No em dashes (CLAUDE.md).

// --- Forbidden raw strings deliberately planted in the payloads. NONE may appear durably. -------
const SPEAKER_ALICE = "Alice Chen";
const SPEAKER_BOB = "Bob Nguyen";
const SPEAKER_CARLA = "Carla Lead";
const SPEAKER_DAVE = "Dave Owner";

// Verbatim transcript turns (raw bodies). Each is a distinct forbidden string.
const TURN_LAUNCH_1 = "Alice Chen: the v2 launch is blocked on the billing migration.";
const TURN_LAUNCH_2 = "Bob Nguyen: I will own the migration and have it done by Friday.";
const TURN_LAUNCH_3 = "Dave Owner: great, then we ship v2 to all customers next Monday.";

const TURN_PRICING_1 = "Carla Lead: customers keep asking for an annual discount tier.";
const TURN_PRICING_2 =
  "Dave Owner: decision, we introduce a 20 percent annual discount starting next quarter.";
const TURN_PRICING_3 = "Alice Chen: I will update the pricing page and the billing config.";

// The generated meeting summaries (raw summary bodies the transport prepends to rawText).
const SUMMARY_LAUNCH =
  "The team agreed the v2 launch ships next Monday once the billing migration lands on Friday.";
const SUMMARY_PRICING =
  "The team decided to add a 20 percent annual discount tier beginning next quarter.";

const KNOWN_FORBIDDEN = [
  SPEAKER_ALICE,
  SPEAKER_BOB,
  SPEAKER_CARLA,
  SPEAKER_DAVE,
  TURN_LAUNCH_1,
  TURN_LAUNCH_2,
  TURN_LAUNCH_3,
  TURN_PRICING_1,
  TURN_PRICING_2,
  TURN_PRICING_3,
  SUMMARY_LAUNCH,
  SUMMARY_PRICING,
];

const DAY_MS = 24 * 60 * 60 * 1000;
function isoDaysAgo(days) {
  return new Date(Date.now() - days * DAY_MS).toISOString();
}

// --- The note corpus ---------------------------------------------------------------------------
// Each note: a list-row { id, created_at } plus a detail { summary, transcript:[{text,speaker}],
// created_at }. The transport's `speaker` is the diarized handle (planted as a display name here so
// the hash-and-discard is exercised against a real name).
const NOTES = {
  "note-v2-launch": {
    created_at: isoDaysAgo(3),
    summary: SUMMARY_LAUNCH,
    transcript: [
      { speaker: SPEAKER_ALICE, text: TURN_LAUNCH_1 },
      { speaker: SPEAKER_BOB, text: TURN_LAUNCH_2 },
      { speaker: SPEAKER_DAVE, text: TURN_LAUNCH_3 },
    ],
  },
  "note-pricing-tier": {
    created_at: isoDaysAgo(6),
    summary: SUMMARY_PRICING,
    transcript: [
      { speaker: SPEAKER_CARLA, text: TURN_PRICING_1 },
      { speaker: SPEAKER_DAVE, text: TURN_PRICING_2 },
      { speaker: SPEAKER_ALICE, text: TURN_PRICING_3 },
    ],
  },
};

// GET /granola/v1/notes : the list page. Single page, no more rows (hasMore omitted/false). The
// transport reads page.data.notes (id + created_at); the transcript is fetched per note next.
function notesListResponse() {
  return {
    notes: Object.entries(NOTES).map(([id, n]) => ({ id, created_at: n.created_at })),
    hasMore: false,
  };
}

// GET /granola/v1/notes/:id?include=transcript : the note enriched with summary + transcript turns.
// Returns null for an unknown id (mock 404s / notImplemented).
function noteResponse(noteId) {
  const note = NOTES[noteId];
  if (!note) return null;
  return {
    id: noteId,
    created_at: note.created_at,
    summary: note.summary,
    transcript: note.transcript,
  };
}

module.exports = {
  KNOWN_FORBIDDEN,
  notesListResponse,
  noteResponse,
  NOTES,
};
