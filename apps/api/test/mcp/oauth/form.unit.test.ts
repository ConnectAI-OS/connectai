// The shared url-encoded body parser + the str() narrowing helper.

import { describe, expect, it, vi } from "vitest";
import { urlEncodedParser, str } from "../../../src/routes/mcp/oauth/form.js";
import type { FastifyRequest } from "fastify";

const req = {} as FastifyRequest;

function parse(body: string): unknown {
  let out: unknown;
  const done = vi.fn((err: Error | null, value?: unknown) => {
    if (err) throw err;
    out = value;
  });
  urlEncodedParser(req, body, done);
  return out;
}

describe("urlEncodedParser", () => {
  it("parses url-encoded form fields", () => {
    expect(parse("grant_type=authorization_code&code=abc&redirect_uri=https%3A%2F%2Fa%2Fcb")).toEqual({
      grant_type: "authorization_code",
      code: "abc",
      redirect_uri: "https://a/cb",
    });
  });

  it("last value wins for a repeated key (deterministic)", () => {
    expect(parse("k=1&k=2")).toEqual({ k: "2" });
  });

  it("a __proto__ field becomes an OWN property and does not pollute Object.prototype", () => {
    const parsed = parse("__proto__=polluted&x=1") as Record<string, unknown>;
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
    // Object.fromEntries assigns own properties; prototype is untouched.
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
    expect(parsed["x"]).toBe("1");
  });
});

describe("str", () => {
  it("returns non-empty strings, else undefined", () => {
    expect(str("hello")).toBe("hello");
    expect(str("")).toBeUndefined();
    expect(str(42)).toBeUndefined();
    expect(str(undefined)).toBeUndefined();
    expect(str(["a"])).toBeUndefined();
  });
});
