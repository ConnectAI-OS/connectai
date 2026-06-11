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

  it("is idempotent when entity-decoded angle brackets remain (cor-0 regression)", () => {
    // `&lt;your-name&gt;` decodes to the literal `<your-name>` on the first clean. A second clean must
    // NOT strip it as a tag (it carries no known HTML tag name), or real prose would vanish on re-ingest.
    const raw = "<p>Type &lt;your-name&gt; in the box.</p>";
    const once = cleanRawText(raw);
    expect(once).toBe("Type <your-name> in the box.");
    expect(cleanRawText(once)).toBe(once);
  });
});

describe("cleanRawText (plain-text angle brackets are NOT HTML; cor-1)", () => {
  it("preserves generics / JSX / placeholders in plain-text bodies", () => {
    // None of these carry a known HTML tag name or a closing tag, so they are NOT treated as HTML and
    // the distinctive tokens (which lexical recall depends on) survive intact.
    expect(cleanRawText("Use the type List<String> in your code.")).toBe(
      "Use the type List<String> in your code.",
    );
    expect(cleanRawText("Render the <Component> with <AnotherThing> nested.")).toBe(
      "Render the <Component> with <AnotherThing> nested.",
    );
    expect(cleanRawText("Replace <your-name> and <order-id> with real values.")).toBe(
      "Replace <your-name> and <order-id> with real values.",
    );
    // NOTE: a token that collides with a real HTML tag NAME (e.g. `<b ...>`, `<a ...>`) is inherently
    // ambiguous and is treated as markup; the preserved cases above are non-tag-name tokens, which is
    // where the lexical-recall value lives.
  });

  it("still strips a body that carries a genuine HTML tag name or a closing tag", () => {
    expect(cleanRawText("<div>real markup</div>")).toBe("real markup");
    expect(cleanRawText("<p>wrapped</p>")).toBe("wrapped");
  });
});

describe("cleanRawText (edge cases)", () => {
  it("returns empty string for empty or non-string input (tst-0)", () => {
    expect(cleanRawText("")).toBe("");
    // The typeof guard exists because providers can hand back non-strings.
    expect(cleanRawText(undefined as unknown as string)).toBe("");
    expect(cleanRawText(null as unknown as string)).toBe("");
  });

  it("decodes lowercase QP hex and preserves a trailing bare '=' (tst-3)", () => {
    expect(cleanRawText("price =e2=82=ac9")).toBe("price €9");
    expect(cleanRawText("foo=")).toBe("foo=");
  });

  it("does not throw on a malformed / overflow numeric entity, decoding it away (tst-4)", () => {
    expect(() => cleanRawText("<p>&#999999999;</p>")).not.toThrow();
    expect(cleanRawText("<p>&#999999999;</p>")).toBe("");
  });

  it("removes a tag whose attribute value contains a literal '>' (cor-2)", () => {
    // The quote-aware tag strip must not terminate the tag at the '>' inside the quoted attribute.
    expect(cleanRawText('<a title="a > b">click</a> end')).toBe("click end");
    // Single-quoted variant exercises the other arm of the quote-aware regex (tst-7).
    expect(cleanRawText("<a title='a > b'>click</a> end")).toBe("click end");
  });

  it("removes a tag with an UNQUOTED attribute carrying a lone quote (cor-3 fallback strip)", () => {
    // `alt=Joi's photo` has no closing quote; the fallback strip must still remove the whole tag so no
    // markup leaks into the durable substrate.
    expect(cleanRawText("<p>Hello</p><img src=logo.png alt=Joi's photo><p>bye</p>")).toBe(
      "Hello\nbye",
    );
    expect(cleanRawText("<p>x</p><img src=logo.png alt=Joi's photo>")).not.toMatch(/<[a-zA-Z]/);
  });

  it("strips a body whose ONLY tags are namespaced / uncommon via the closing-tag signal (cor-4)", () => {
    // `<o:p>...</o:p>` is not in the known-tag allowlist, but the closing tag `</o:p>` marks it as HTML.
    expect(cleanRawText("<o:p>quarterly numbers attached</o:p>")).toBe("quarterly numbers attached");
    expect(cleanRawText("<v:shape>logo</v:shape>")).toBe("logo");
  });

  it("detects and strips a doctype-led HTML body (tst-6)", () => {
    expect(cleanRawText("<!DOCTYPE html><body><p>hi there</p></body>")).toBe("hi there");
  });

  it("is LINEAR on a crafted no-'>' tail in an HTML body (cor-5 ReDoS guard)", () => {
    // An HTML-classified body (leading </p> is the structural signal) followed by a long run of `<a`
    // tag-starts with NO closing `>`. A backtracking quote-aware REGEX is O(n^2) here (tens of seconds
    // on the synchronous ingest hot path); the linear scanner stays well under a few ms.
    const hostile = "<p>hi</p>" + "x<a ".repeat(60000); // ~240KB, attacker-shaped
    const start = Date.now();
    const out = cleanRawText(hostile);
    const elapsed = Date.now() - start;
    expect(elapsed).toBeLessThan(500);
    // The real content survives; the unterminated tag tail is stripped.
    expect(out.startsWith("hi")).toBe(true);
  });
});

describe("cleanRawText (control characters)", () => {
  const NUL = String.fromCharCode(0); // 0x00, the byte Postgres text columns reject (error 22021)
  const BEL = String.fromCharCode(7); // 0x07, a representative other C0 control char
  const CR = String.fromCharCode(13); // 0x0D, deliberately PRESERVED by the control-strip
  const DEL = String.fromCharCode(127); // 0x7F

  it("strips a NUL byte so a Postgres text column never rejects the chunk (error 22021)", () => {
    const out = cleanRawText(`hello${NUL}world`);
    expect(out).toBe("helloworld");
    expect(out).not.toContain(NUL);
  });

  it("strips a quoted-printable =00 escape that decodes to a NUL byte", () => {
    // =00 is detected as QP, decoded to a literal 0x00 byte, then stripped. This proves control-char
    // removal runs AFTER quoted-printable decode (the live-mailbox vector).
    const out = cleanRawText("a=00b");
    expect(out).toBe("ab");
    expect(out).not.toContain(NUL);
  });

  it("strips other C0 control chars and DEL while preserving tab and newline", () => {
    expect(cleanRawText(`ab${BEL}cd${DEL}`)).toBe("abcd");
    // Tab collapses to a space (existing whitespace rule); newline is preserved.
    expect(cleanRawText("line1\nline2\tcol")).toBe("line1\nline2 col");
  });

  it("preserves CR (0x0D), which collapseWhitespace then normalizes to a newline", () => {
    // The strip deliberately keeps CR. If CR were dropped instead, the output would be "ab" (no
    // newline); preserving it lets collapseWhitespace normalize CR -> LF, so the line break survives.
    expect(cleanRawText(`a${CR}b`)).toBe("a\nb");
  });

  it("is idempotent on text containing a control char", () => {
    const once = cleanRawText(`x${NUL}yz`);
    expect(cleanRawText(once)).toBe(once);
    expect(once).toBe("xyz");
  });
});
