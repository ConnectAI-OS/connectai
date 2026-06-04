// Unit: WEB_ORIGIN parsing into the CORS allowlist (no network, no DB).
//
// CORS is scoped to the SPA's origin(s). Prod web can be reachable at more than
// one origin (apex + www, a custom domain + the platform URL), so WEB_ORIGIN is
// a COMMA-SEPARATED list. `webOrigins()` is the single source of truth both the
// CORS registration (apps/api/src/index.ts) and the OAuth post-connect redirect
// (`webBase`) read, so they never disagree on what the SPA origin is.
//
// `webBase()` stays a single string (the CANONICAL origin = the first entry),
// because the post-connect Location can only point at one origin.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { webBase, webOrigins } from "../../src/routes/oauth/request-origin.js";

describe("webOrigins / webBase", () => {
  const original = process.env["WEB_ORIGIN"];

  beforeEach(() => {
    delete process.env["WEB_ORIGIN"];
  });

  afterEach(() => {
    if (original === undefined) delete process.env["WEB_ORIGIN"];
    else process.env["WEB_ORIGIN"] = original;
  });

  it("parses a single origin", () => {
    process.env["WEB_ORIGIN"] = "https://app.connai.dev";
    expect(webOrigins()).toEqual(["https://app.connai.dev"]);
    expect(webBase()).toBe("https://app.connai.dev");
  });

  it("parses a comma-separated list of origins", () => {
    process.env["WEB_ORIGIN"] = "https://connai.dev,https://www.connai.dev";
    expect(webOrigins()).toEqual([
      "https://connai.dev",
      "https://www.connai.dev",
    ]);
  });

  it("strips trailing slashes and surrounding whitespace per entry", () => {
    process.env["WEB_ORIGIN"] = " https://connai.dev/ , https://www.connai.dev/ ";
    expect(webOrigins()).toEqual([
      "https://connai.dev",
      "https://www.connai.dev",
    ]);
  });

  it("drops empty entries from trailing or doubled commas", () => {
    process.env["WEB_ORIGIN"] = "https://connai.dev,,";
    expect(webOrigins()).toEqual(["https://connai.dev"]);
  });

  it("uses the FIRST entry as the canonical webBase", () => {
    process.env["WEB_ORIGIN"] = "https://app.connai.dev,https://connai.dev";
    expect(webBase()).toBe("https://app.connai.dev");
  });

  it("falls back to the localhost dev origin when unset", () => {
    expect(webOrigins()).toEqual(["http://localhost:5173"]);
    expect(webBase()).toBe("http://localhost:5173");
  });

  it("falls back to localhost when set to only whitespace/commas", () => {
    process.env["WEB_ORIGIN"] = " , ,";
    expect(webOrigins()).toEqual(["http://localhost:5173"]);
  });
});
