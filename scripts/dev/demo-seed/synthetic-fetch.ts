// A synthetic `fetch` (typeof fetch) that routes requests to in-process AsterOps fixture payloads, so
// a connector's REAL transport builder (buildGmailTransports / createSlackTransport / ...) parses
// canned data exactly as it parses a live provider, with no HTTP server and without touching the
// shared privacy fixtures in scripts/test. Each connector seed declares routes; the first route whose
// matcher accepts (method, url, body) responds. No em dashes (CLAUDE.md).

export interface SyntheticRoute {
  /** Return true if this route handles the request. */
  match(req: { method: string; url: URL; body: unknown }): boolean;
  /** The JSON body to return (status 200) for a matched request. */
  respond(req: { method: string; url: URL; body: unknown }): unknown;
}

/**
 * Build a `typeof fetch` that answers from `routes`. An unmatched request returns 404 with a clear
 * body (so a missing route surfaces loudly in the connector's error path rather than hanging). The
 * returned function ignores credentials/headers: auth is already stubbed at the connector (mock token
 * repo / token arg), and these payloads are synthetic.
 */
export function buildSyntheticFetch(routes: readonly SyntheticRoute[]): typeof fetch {
  const syntheticFetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const method = (init?.method ?? "GET").toUpperCase();
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(rawUrl);
    let body: unknown = undefined;
    if (typeof init?.body === "string" && init.body.length > 0) {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const req = { method, url, body };
    for (const route of routes) {
      if (route.match(req)) {
        const json = route.respond(req);
        return new Response(JSON.stringify(json), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
    }
    return new Response(
      JSON.stringify({ error: `no synthetic route for ${method} ${url.pathname}` }),
      { status: 404, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
  return syntheticFetch;
}

/** Convenience matcher: exact method + pathname (query ignored). */
export function pathIs(method: string, pathname: string): SyntheticRoute["match"] {
  return (req) => req.method === method.toUpperCase() && req.url.pathname === pathname;
}

/** Convenience matcher: method + a pathname regex (e.g. /threads/:id). */
export function pathMatches(method: string, re: RegExp): SyntheticRoute["match"] {
  return (req) => req.method === method.toUpperCase() && re.test(req.url.pathname);
}
