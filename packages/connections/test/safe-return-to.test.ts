import { describe, it, expect } from "vitest";
import { safeReturnTo } from "../src/oauth/safe-return-to.js";

const DEFAULT = "/connections";

describe("safeReturnTo open-redirect guard", () => {
  it("passes a valid same-origin path through unchanged", () => {
    // FIX-1: the SPA now sends a RELATIVE /connections path; it must survive the guard verbatim so
    // the api can resolve it against the WEB origin for the final redirect.
    expect(safeReturnTo("/connections")).toBe("/connections");
    expect(safeReturnTo("/connections/gmail")).toBe("/connections/gmail");
    expect(safeReturnTo("/dashboard?tab=email")).toBe("/dashboard?tab=email");
  });

  // A bare (non-slash-prefixed) value is not a same-origin absolute path and is rejected: a relative
  // value like "connections" or "evil.com/path" could resolve against the wrong base.
  it("rejects a non-slash-prefixed value", () => {
    expect(safeReturnTo("connections")).toBe(DEFAULT);
    expect(safeReturnTo("evil.example/path")).toBe(DEFAULT);
  });

  it("falls back to DEFAULT for empty / null / undefined", () => {
    expect(safeReturnTo(null)).toBe(DEFAULT);
    expect(safeReturnTo(undefined)).toBe(DEFAULT);
    expect(safeReturnTo("")).toBe(DEFAULT);
  });

  // Vector 1: external redirect.
  it("rejects an external absolute URL", () => {
    expect(safeReturnTo("https://evil.example/path")).toBe(DEFAULT);
    expect(safeReturnTo("http://evil.example")).toBe(DEFAULT);
  });

  // Vector 2: protocol-relative URL.
  it("rejects a protocol-relative URL", () => {
    expect(safeReturnTo("//evil.example/path")).toBe(DEFAULT);
  });

  // Vector 3: backslash-containing URL. WHATWG URL parses a leading-backslash path to a foreign
  // origin; any backslash is rejected before that can happen.
  it("rejects a backslash-containing URL", () => {
    expect(safeReturnTo("/\\evil.example/path")).toBe(DEFAULT);
    expect(safeReturnTo("/path\\to\\thing")).toBe(DEFAULT);
  });

  // Vector 4: control-character-containing URL. WHATWG URL strips TAB/LF/CR before parsing, so these
  // must be rejected before the slash checks. Built via fromCharCode so the source has no literal
  // control bytes.
  it("rejects control-char-containing URLs (TAB / LF / CR / NUL / DEL)", () => {
    const TAB = String.fromCharCode(0x09);
    const LF = String.fromCharCode(0x0a);
    const CR = String.fromCharCode(0x0d);
    const NUL = String.fromCharCode(0x00);
    const DEL = String.fromCharCode(0x7f);
    expect(safeReturnTo("/" + TAB + "//evil.example")).toBe(DEFAULT);
    expect(safeReturnTo("/" + LF + "//evil.example")).toBe(DEFAULT);
    expect(safeReturnTo("/" + CR + "//evil.example")).toBe(DEFAULT);
    expect(safeReturnTo("/" + NUL + "evil")).toBe(DEFAULT);
    expect(safeReturnTo("/" + DEL + "evil")).toBe(DEFAULT);
  });
});
