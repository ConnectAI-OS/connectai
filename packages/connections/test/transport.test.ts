import { describe, it, expect } from "vitest";
import { buildRfc822Message } from "../src/oauth/transport.js";

function decode(raw: string): string {
  return Buffer.from(raw, "base64url").toString("utf8");
}

describe("buildRfc822Message", () => {
  it("strips CR/LF from header values (header-injection guard)", () => {
    const CRLF = String.fromCharCode(0x0d) + String.fromCharCode(0x0a);
    const raw = buildRfc822Message({
      from: "owner@example.com",
      to: "dest@example.com",
      subject: `Hello${CRLF}Bcc: attacker@evil.example`,
      body: "hi",
    });
    const message = decode(raw);
    // The injected Bcc header must NOT appear as its own header line. After stripping CR/LF the
    // subject collapses to a single line, so "Bcc:" survives only as inline subject text, never as
    // a header at the start of a line.
    const lines = message.split(CRLF);
    expect(lines.some((line) => line.startsWith("Bcc:"))).toBe(false);
    // The subject line itself contains the flattened text (no newline injected).
    const subjectLine = lines.find((line) => line.startsWith("Subject:"));
    expect(subjectLine).toContain("Bcc: attacker@evil.example");
  });

  it("RFC 2047-encodes a non-ASCII subject", () => {
    const raw = buildRfc822Message({
      from: "owner@example.com",
      to: "dest@example.com",
      subject: "Hi José", // contains a combining acute accent (non-ASCII)
      body: "hi",
    });
    const message = decode(raw);
    const subjectLine = message
      .split(String.fromCharCode(0x0d) + String.fromCharCode(0x0a))
      .find((line) => line.startsWith("Subject:"));
    expect(subjectLine).toContain("=?UTF-8?B?");
    expect(subjectLine).toContain("?=");
  });

  it("leaves a pure-ASCII subject unencoded", () => {
    const raw = buildRfc822Message({
      from: "owner@example.com",
      to: "dest@example.com",
      subject: "Plain subject",
      body: "hi",
    });
    const message = decode(raw);
    expect(message).toContain("Subject: Plain subject");
    expect(message).not.toContain("=?UTF-8?B?");
  });

  it("produces a multipart/alternative shape when html is present", () => {
    const raw = buildRfc822Message({
      from: "owner@example.com",
      to: "dest@example.com",
      subject: "Multi",
      body: "plain part",
      html: "<p>html part</p>",
    });
    const message = decode(raw);
    expect(message).toContain("Content-Type: multipart/alternative; boundary=");
    expect(message).toContain("=_cobrain_");
    expect(message).toContain('Content-Type: text/plain; charset="UTF-8"');
    expect(message).toContain('Content-Type: text/html; charset="UTF-8"');
    expect(message).toContain("plain part");
    expect(message).toContain("<p>html part</p>");
    // text/plain must precede text/html so HTML-preferring clients render the second part.
    expect(message.indexOf("plain part")).toBeLessThan(message.indexOf("<p>html part</p>"));
  });

  it("includes In-Reply-To / References when present (stripped of CR/LF)", () => {
    const CRLF = String.fromCharCode(0x0d) + String.fromCharCode(0x0a);
    const raw = buildRfc822Message({
      from: "owner@example.com",
      to: "dest@example.com",
      subject: "Re: thread",
      body: "reply",
      inReplyTo: `<abc@mail>${CRLF}X-Evil: 1`,
      references: "<root@mail> <abc@mail>",
    });
    const message = decode(raw);
    const lines = message.split(CRLF);
    expect(lines.some((line) => line.startsWith("X-Evil:"))).toBe(false);
    expect(lines.some((line) => line.startsWith("In-Reply-To:"))).toBe(true);
    expect(lines.some((line) => line.startsWith("References:"))).toBe(true);
  });
});
