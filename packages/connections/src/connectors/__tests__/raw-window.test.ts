import { describe, it, expect } from "vitest";
import { windowRawText } from "../raw-window.js";

describe("windowRawText (cleans before windowing)", () => {
  it("emits chunks with NO HTML tag and NO quoted-printable artifact for an HTML+QP input", () => {
    // A raw input poisoned with BOTH HTML tags and quoted-printable artifacts (exactly the live-stack
    // failure: `=C2=A0=C2=A0[Strava]` and `dy> </html><div style=`). After S6, windowRawText runs
    // cleanRawText first, so every emitted chunk is clean prose.
    const poisoned =
      "<html><head><style>.h{font:0}</style></head><body>" +
      "<p>Your=C2=A0order=C2=A0is=C2=A0ready</p>" +
      '<table><tr><td style="padding:0">Total &amp; due: =E2=82=AC42</td></tr></table>' +
      '<a href="https://shop.example/track">track it</a></body></html>';

    const chunks = windowRawText(poisoned);
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    for (const chunk of chunks) {
      // No opening HTML tag survives.
      expect(chunk.text).not.toMatch(/<[a-zA-Z]/);
      // No quoted-printable =XX artifact survives.
      expect(chunk.text).not.toMatch(/=[0-9A-Fa-f]{2}/);
    }
    // The meaningful words are still present after cleaning.
    const all = chunks.map((c) => c.text).join(" ");
    expect(all).toContain("order");
    expect(all).toContain("ready");
    expect(all).toContain("track it");
    expect(all).toContain("Total & due");
  });

  it("leaves clean plain text intact and still windows long input", () => {
    const clean = "This is a clean plain-text email body with no markup.";
    const chunks = windowRawText(clean);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.text).toBe(clean);
  });

  it("windows a long body into multiple ordered, overlapping chunks cutting on whitespace (tst-1)", () => {
    // 30 words of ~9 chars each; force a small window so the loop splits into several chunks.
    const body = Array.from({ length: 30 }, (_, i) => `word${String(i).padStart(4, "0")}`).join(" ");
    const chunks = windowRawText(body, { maxChars: 40, overlapChars: 8 });
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    // seq is a gapless 0-based run.
    expect(chunks.map((c) => c.seq)).toEqual(chunks.map((_, i) => i));
    for (const [i, c] of chunks.entries()) {
      expect(c.text.length).toBeLessThanOrEqual(40);
      expect(c.endOffset!).toBeGreaterThan(c.startOffset!);
      // Overlap: each chunk starts before the previous one ended (forward progress + small overlap).
      if (i > 0) expect(c.startOffset!).toBeLessThan(chunks[i - 1]!.endOffset!);
    }
    // First and last words are present across the reconstructed coverage.
    const joined = chunks.map((c) => c.text).join(" ");
    expect(joined).toContain("word0000");
    expect(joined).toContain("word0029");
  });

  it("returns an empty array for empty / whitespace-only / cleaned-to-nothing input (tst-2)", () => {
    expect(windowRawText("")).toEqual([]);
    expect(windowRawText("   \n\n  \t ")).toEqual([]);
    // A body that is pure non-content markup cleans away to nothing.
    expect(windowRawText("<style>p{color:red}</style>")).toEqual([]);
  });
});
