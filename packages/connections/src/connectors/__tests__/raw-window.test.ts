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

  it("windows a long body into multiple ordered TOKEN chunks preserving ALL content (tst-0/tst-1)", () => {
    const words = Array.from({ length: 400 }, (_, i) => `word${String(i).padStart(4, "0")}`);
    const body = words.join(" ");
    const chunks = windowRawText(body, { maxTokens: 50, overlapTokens: 10 });
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    // seq is a gapless 0-based run.
    expect(chunks.map((c) => c.seq)).toEqual(chunks.map((_, i) => i));
    // FULL-CONTENT reconstruction: EVERY word survives across the windows (no interior loss).
    const joined = chunks.map((c) => c.text).join(" ");
    for (const w of words) expect(joined).toContain(w);
  });

  it("overlaps adjacent chunks (a boundary fact is not split out of both) and never loops (tst-1)", () => {
    const body = Array.from({ length: 300 }, (_, i) => `tok${i}`).join(" ");
    const chunks = windowRawText(body, { maxTokens: 40, overlapTokens: 12 });
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    // Adjacent chunks share text at the boundary: some trailing word of chunk N reappears in chunk N+1.
    let sawOverlap = false;
    for (let i = 1; i < chunks.length; i++) {
      const prevWords = chunks[i - 1]!.text.split(/\s+/).filter(Boolean);
      const tail = prevWords.slice(-3);
      if (tail.some((w) => chunks[i]!.text.includes(w))) sawOverlap = true;
    }
    expect(sawOverlap).toBe(true);
    // Forward progress even when overlap >= maxTokens: the call terminates and still splits.
    const degenerate = windowRawText(body, { maxTokens: 20, overlapTokens: 1000 });
    expect(degenerate.length).toBeGreaterThan(1);
    expect(degenerate.map((c) => c.seq)).toEqual(degenerate.map((_, i) => i));
  });

  it("does not write a U+FFFD replacement char when a window boundary splits a multi-byte char (cor-0)", () => {
    // Emoji (multi-token, multi-byte) + CJK interleaved with words so a small-token window boundary lands
    // mid-character. No chunk may store the replacement char, and the content must survive (via overlap).
    const piece = "alpha \u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467} 你好世界 beta ";
    const body = piece.repeat(40);
    const chunks = windowRawText(body, { maxTokens: 12, overlapTokens: 4 });
    expect(chunks.length).toBeGreaterThan(3);
    const REPLACEMENT_CHAR = String.fromCharCode(0xfffd);
    for (const c of chunks) expect(c.text).not.toContain(REPLACEMENT_CHAR);
    // The CJK + the words survive somewhere across the windows.
    const joined = chunks.map((c) => c.text).join("");
    expect(joined).toContain("你好世界");
    expect(joined).toContain("alpha");
    expect(joined).toContain("beta");
  });

  it("splits token-DENSE content into more chunks than equal-length prose (the embed-drop fix)", () => {
    // Same char length, very different token counts: a no-whitespace base64-like run tokenizes far
    // denser than prose, so it must produce MORE chunks. The old fixed-char window treated them the same
    // and overflowed the embedding context on the dense one (the S9 drop); token-aware windowing fixes it.
    const prose = "the quick brown fox jumps over the lazy dog ".repeat(120);
    const dense = "aGVsbG8gd29ybGQgYmFzZTY0IGVuY29kZWQgc3RyaW5n".repeat(120);
    expect(prose.length).toBeGreaterThan(4000);
    expect(Math.abs(prose.length - dense.length)).toBeLessThan(prose.length); // comparable char length
    const proseChunks = windowRawText(prose);
    const denseChunks = windowRawText(dense);
    expect(denseChunks.length).toBeGreaterThan(proseChunks.length);
  });

  it("returns an empty array for empty / whitespace-only / cleaned-to-nothing input (tst-2)", () => {
    expect(windowRawText("")).toEqual([]);
    expect(windowRawText("   \n\n  \t ")).toEqual([]);
    // A body that is pure non-content markup cleans away to nothing.
    expect(windowRawText("<style>p{color:red}</style>")).toEqual([]);
  });
});
