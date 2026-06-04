// STUB fixtures for the Granola mock endpoints (WP1c fan-out seam).
//
// TODO(WP1c): fill these with canned raw Granola notes + transcripts so the REAL
// GranolaConnector can be driven against the mock the same way Gmail is.
//
// CONTRACT (from packages/connections/src/connectors/granola/transport.ts):
//   GET /granola/v1/notes?[created_after=<iso>&cursor=<opaque>]
//     -> { notes: [ { id, ... } ], nextCursor? }   (or a bare array [ { id } ])
//   GET /granola/v1/notes/:id?include=transcript
//     -> the note enriched with its summary + verbatim transcript (rawText), which the
//        connector synthesizes-and-discards. The list endpoint omits the transcript.
//
// Embed forbidden raw strings (verbatim transcript text, participant display names) so
// the same privacy assertion bites for Granola. Export KNOWN_FORBIDDEN.
//
// No em dashes (CLAUDE.md).

const KNOWN_FORBIDDEN = []; // TODO(WP1c): planted transcript text + participant handles.

// TODO(WP1c): return { notes: [...], nextCursor? } matching the contract above.
function notesListResponse() {
  return { notes: [] };
}

// TODO(WP1c): return the note + transcript for a given id, or null for an unknown id.
function noteResponse(_noteId) {
  return null;
}

module.exports = {
  KNOWN_FORBIDDEN,
  notesListResponse,
  noteResponse,
};
