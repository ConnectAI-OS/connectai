// Shared application/x-www-form-urlencoded body parser for the OAuth endpoints
// (the consent POST and the token POST). The rest of the app speaks JSON, so this
// parser is registered ONLY inside the encapsulated child plugins that need it
// (it never becomes a global content-type parser). No em dashes (CLAUDE.md).

import type { FastifyRequest } from "fastify";

export const URL_ENCODED = "application/x-www-form-urlencoded";

/** Narrow an unknown (a query/body field) to a non-empty string, else undefined. */
export function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

export function urlEncodedParser(
  _req: FastifyRequest,
  body: string,
  done: (err: Error | null, body?: unknown) => void,
): void {
  try {
    done(null, Object.fromEntries(new URLSearchParams(body)));
  } catch (err) {
    done(err as Error);
  }
}
