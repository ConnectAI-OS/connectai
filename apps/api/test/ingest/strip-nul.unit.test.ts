// stripNul is the categorical write-boundary guard for Chunk text. Postgres `text` columns cannot
// store a NUL byte (0x00) even though it is valid UTF-8 ("invalid byte sequence for encoding UTF8:
// 0x00", error 22021). cleanRawText strips control chars from the raw substrate at the connector
// boundary, but derivedText (LLM output) and the ingest-side windowRawString fallback do not pass
// through it, so persistChunk applies stripNul to every text field before chunk.create. A live Gmail
// body with an embedded NUL (or a `=00` quoted-printable escape) previously crashed the derive stage
// and dropped the record.

import { describe, expect, it } from "vitest";
import { stripNul } from "../../src/application/services/ingest/brain-sinks.js";

const NUL = String.fromCharCode(0);

describe("stripNul", () => {
  it("removes an embedded NUL byte", () => {
    const out = stripNul(`hello${NUL}world`);
    expect(out).toBe("helloworld");
    expect(out).not.toContain(NUL);
  });

  it("removes multiple NUL bytes including leading and trailing", () => {
    expect(stripNul(`${NUL}a${NUL}${NUL}b${NUL}`)).toBe("ab");
  });

  it("leaves text with no NUL untouched (including tabs and newlines)", () => {
    const clean = "line1\nline2\tcol";
    expect(stripNul(clean)).toBe(clean);
  });

  it("returns an empty string unchanged", () => {
    expect(stripNul("")).toBe("");
  });
});
