# S6 verification plan (written BEFORE implementing)

> specToProvenPR stage S6 (shared clean-text extraction). Stacked on S5. No em dashes.

## Problem (proven on the live stack)

Raw bodies are stored undecoded + un-stripped. Live-mailbox query citations came back as
`=C2=A0=C2=A0[Strava](...)` (quoted-printable MIME) and `dy> </html><div style='...'` (raw HTML);
73% of chunks carry HTML tags. Recall finds the right emails but returns garbage segments, so compose
declines `no-grounding` on content that is present. The substrate is poisoned.

## Scope (IN)

1. **Shared `cleanRawText(raw): string`** (new `packages/connections/src/connectors/raw-clean.ts`):
   - **Decode quoted-printable** when present: drop soft line breaks (`=\r?\n`), decode `=XX` hex
     byte sequences (UTF-8 aware, so `=C2=A0` becomes a non-breaking space then a normal space).
   - **Strip HTML to text** when present: remove `<script>/<style>/<head>` blocks and comments; map
     block-closers + `<br>` (`</p> </div> </tr> </li> </h1-6> <br>`) to newlines; strip remaining tags;
     decode HTML entities (`&amp; &lt; &gt; &quot; &#39; &nbsp; &#NN; &#xNN;`).
   - **Collapse whitespace**: runs of spaces to one, 3+ newlines to two, trim. Drop pure tracking junk.
   - Plain text passes through essentially unchanged (idempotent on clean input).
2. **`windowRawText` runs `cleanRawText` first** (raw-window.ts), so EVERY connector's rawChunks are
   cleaned automatically (the universal stripper the founder asked for).
3. **Gmail `extractBodyFromPayload` prefers `text/plain`** (gmail/thread.ts): recurse parts, choose
   the `text/plain` part when present (clean source), fall back to `text/html` (then cleanRawText
   strips it). Keep base64url decode.

## DEFERRED (NOT S6)
The citation-on-decline UX, citation snippet/sender/date + per-thread dedup, the isBulk-sender
exclusion in "who emails me most", entity-label surfacing in the Knowledge bank. (Separate UI/loop
stages; noted from the live test.)

## Observable proof (the SAME live test, re-run)
- **Unit:** cleanRawText decodes `=C2=A0` to a space, removes soft breaks, strips a real HTML email to
  readable prose (no tags, entities decoded), leaves clean text unchanged; windowRawText emits clean
  chunks (assert no `<tag>` and no `=[0-9A-F]{2}` in any chunk for an HTML+QP fixture); gmail
  extractBodyFromPayload returns the text/plain part for a multipart fixture.
- **Live (the re-run):** re-ingest the connected mailbox; `Chunk.rawText` samples are clean prose (no
  `<td style=`, no `=C2=A0`); then re-run the SAME probes (muscle cramps, Live Fit Gym, who emails me
  most, dad's gift) and show the previously-`no-grounding` declines now return GROUNDED answers with
  citations (and the unanswerable dad's-gift still declines, correctly).
- **No regression:** the S5 connector tests + the governed-raw recall/ingest tests stay green.

## Gate
PROOF (the re-run shows grounded answers) + `/review` zero + full suite/CI green. Then open the S6 PR
(base feat/governed-raw-s5-connectors, stacked) and STOP for human merge.
