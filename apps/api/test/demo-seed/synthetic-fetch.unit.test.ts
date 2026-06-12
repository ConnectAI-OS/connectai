// Unit: the synthetic fetch router (buildSyntheticFetch) that lets a connector's real transport parse
// in-process AsterOps fixtures. Proves: the first matching route answers with 200 + its JSON; method
// and pathname are matched; a POST body is parsed and passed to the matcher/responder; an unmatched
// request returns a loud 404 (so a missing route fails the connector rather than hanging).
// No em dashes (CLAUDE.md).
import { describe, it, expect } from "vitest";

import { buildSyntheticFetch, pathIs, pathMatches } from "../../../../scripts/dev/demo-seed/synthetic-fetch.js";

describe("buildSyntheticFetch", () => {
  it("answers the first matching route with 200 + its JSON", async () => {
    const fetchFn = buildSyntheticFetch([
      { match: pathIs("GET", "/gmail/v1/users/me/threads"), respond: () => ({ threads: [{ id: "t1" }] }) },
    ]);
    const res = await fetchFn("https://www.googleapis.com/gmail/v1/users/me/threads?q=anything");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ threads: [{ id: "t1" }] });
  });

  it("matches a pathname regex and exposes the captured id to the responder via the URL", async () => {
    const fetchFn = buildSyntheticFetch([
      {
        match: pathMatches("GET", /^\/gmail\/v1\/users\/me\/threads\/([^/]+)$/),
        respond: (req) => ({ id: req.url.pathname.split("/").pop() }),
      },
    ]);
    const res = await fetchFn("https://x/gmail/v1/users/me/threads/t_acme?format=full");
    expect(await res.json()).toEqual({ id: "t_acme" });
  });

  it("parses a JSON POST body and passes it to the responder", async () => {
    const fetchFn = buildSyntheticFetch([
      { match: pathIs("POST", "/v1/search"), respond: (req) => ({ echoedFilter: (req.body as { filter?: unknown }).filter }) },
    ]);
    const res = await fetchFn("https://api.notion.com/v1/search", {
      method: "POST",
      body: JSON.stringify({ filter: { property: "object", value: "page" } }),
    });
    expect(await res.json()).toEqual({ echoedFilter: { property: "object", value: "page" } });
  });

  it("returns a loud 404 for an unmatched request", async () => {
    const fetchFn = buildSyntheticFetch([{ match: pathIs("GET", "/v1/notes"), respond: () => ({ notes: [] }) }]);
    const res = await fetchFn("https://x/v1/unmapped");
    expect(res.status).toBe(404);
    expect((await res.json()).error).toContain("no synthetic route");
  });
});
