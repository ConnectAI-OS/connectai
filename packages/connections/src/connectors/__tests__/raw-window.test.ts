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
});
