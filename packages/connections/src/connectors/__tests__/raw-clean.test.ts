import { describe, it, expect } from "vitest";
import { cleanRawText } from "../raw-clean.js";

describe("cleanRawText (quoted-printable)", () => {
  it("decodes a single =XX byte (=A0 nbsp pair) to a normal space", () => {
    // =C2=A0 is the UTF-8 byte run for U+00A0 (non-breaking space). After QP decode it is a nbsp,
    // and the whitespace-collapse step turns nbsp into a normal space.
    const out = cleanRawText("foo=C2=A0bar");
    expect(out).toBe("foo bar");
  });

  it("removes soft line breaks (=\\n) joining the wrapped line", () => {
    expect(cleanRawText("foo=\nbar")).toBe("foobar");
    expect(cleanRawText("foo=\r\nbar")).toBe("foobar");
  });

  it("decodes a multi-byte UTF-8 run (=E2=82=AC -> euro sign)", () => {
    expect(cleanRawText("price =E2=82=AC9")).toBe("price €9");
  });

  it("preserves a literal '2 = 2' that is not a QP escape", () => {
    // The '=' here is not followed by two hex digits and is not a trailing soft break, so it is a
    // literal equals sign and must survive untouched.
    expect(cleanRawText("2 = 2")).toBe("2 = 2");
  });
});

describe("cleanRawText (HTML)", () => {
  it("strips a small HTML email to readable prose with no tags and decoded entities", () => {
    const html = [
      "<html><head><style>.x{color:red}</style></head>",
      "<body><p>Hello &amp; welcome</p>",
      "<table><tr><td>Item&nbsp;1</td></tr></table>",
      '<a href="https://example.com">link text</a><br>',
      "<p>1 &lt; 2 &gt; 0</p></body></html>",
    ].join("");
    const out = cleanRawText(html);
    // No tags survive.
    expect(out).not.toMatch(/<[a-zA-Z/]/);
    // The <style> block content is gone.
    expect(out).not.toContain("color:red");
    // Entities are decoded.
    expect(out).toContain("Hello & welcome");
    expect(out).toContain("Item 1");
    expect(out).toContain("link text");
    expect(out).toContain("1 < 2 > 0");
  });

  it("fully removes script and style blocks", () => {
    const html =
      "<div>keep me<script>alert('x')</script><style>p{margin:0}</style>also keep</div>";
    const out = cleanRawText(html);
    expect(out).toContain("keep me");
    expect(out).toContain("also keep");
    expect(out).not.toContain("alert");
    expect(out).not.toContain("margin");
  });

  it("removes HTML comments entirely", () => {
    const out = cleanRawText("<p>before<!-- hidden tracking -->after</p>");
    expect(out).not.toContain("hidden tracking");
    expect(out).toContain("before");
    expect(out).toContain("after");
  });

  it("decodes numeric entities (decimal and hex)", () => {
    expect(cleanRawText("<p>&#39;quoted&#39; and &#x41;</p>")).toContain("'quoted' and A");
  });
});

describe("cleanRawText (whitespace + idempotence)", () => {
  it("collapses runs of spaces and excess blank lines", () => {
    expect(cleanRawText("a    b")).toBe("a b");
    expect(cleanRawText("line1\n\n\n\nline2")).toBe("line1\n\nline2");
  });

  it("leaves already-clean plain text unchanged (idempotent)", () => {
    const clean = "Hi Owner,\n\nThanks for the update. Talk soon.\n\nRegards,\nAlice";
    expect(cleanRawText(clean)).toBe(clean);
    // Running twice is stable.
    expect(cleanRawText(cleanRawText(clean))).toBe(clean);
  });

  it("is idempotent on an HTML+QP input (running it twice equals running once)", () => {
    const raw = "<p>Hello&nbsp;=E2=82=AC</p>";
    const once = cleanRawText(raw);
    expect(cleanRawText(once)).toBe(once);
  });
});
