// S13 (TASK): the self-host .env.example must list EVERY OAuth connector's exact
// client-id/secret env var names, so an operator never has to guess them (the names
// are non-uniform: GOOGLE_OAUTH_* infix, INTUIT_* for QuickBooks, etc). This pins
// .env.example against the OAUTH_CONFIG registry (the source of truth): if a
// connector is added to the registry but not documented in .env.example, this fails.
// No em dashes (CLAUDE.md).

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { OAUTH_CONFIG } from "@connectai/connections";

const here = dirname(fileURLToPath(import.meta.url));
const ENV_EXAMPLE = resolve(here, "../../../../deploy/selfhost/.env.example");

describe("deploy/selfhost/.env.example OAuth coverage", () => {
  const text = readFileSync(ENV_EXAMPLE, "utf8");
  const configs = Object.entries(OAUTH_CONFIG);

  it("the registry is non-empty (guards against a vacuous pass)", () => {
    // If OAUTH_CONFIG ever resolved empty (a barrel-export regression), the loops
    // below would pass with zero coverage. Pin a floor so that fails loudly instead.
    expect(configs.length).toBeGreaterThanOrEqual(15);
  });

  it("lists the exact client-id + client-secret env var for every OAuth connector", () => {
    const missing: string[] = [];
    for (const [provider, cfg] of configs) {
      for (const env of [cfg.clientIdEnv, cfg.clientSecretEnv]) {
        // Match the var as a key (start of line, possibly commented) so a stray
        // mention in prose does not count: `KEY=` or `# KEY=`.
        const re = new RegExp(`^\\s*#?\\s*${env}=`, "m");
        if (!re.test(text)) missing.push(`${provider}: ${env}`);
      }
    }
    expect(missing, `Missing from .env.example:\n${missing.join("\n")}`).toEqual([]);
  });

  it("documents each connector's redirect slug in a structured form (not an incidental substring)", () => {
    // The slug must appear anchored: either the `(slug: <slug>)` annotation or the
    // `/oauth/<slug>/callback` redirect form. A bare substring check would pass on an
    // incidental match (e.g. a future 'git' inside 'github'), so anchor it.
    const missingSlugs = configs
      .map(([provider]) => provider)
      .filter((slug) => {
        // Anchored: `(slug: <slug>` followed by `)` or `;` (a trailing note), or the
        // `/oauth/<slug>/callback` redirect form. Both are deliberate, not incidental.
        const re = new RegExp(`\\(slug:\\s*${slug}[);]|/oauth/${slug}/callback`);
        return !re.test(text);
      });
    expect(missingSlugs, `Slugs missing a structured reference in .env.example: ${missingSlugs.join(", ")}`).toEqual([]);
  });

  it("contains no orphaned/typo'd client-id/secret key that is not in the registry (reverse check)", () => {
    // The complementary footgun: a stale or mistyped var actively misleads the
    // operator. Match the credential-key shape loosely (_CL<letters>_ID/SECRET) so a
    // typo IN the CLIENT token (INTUIT_CLEINT_ID) is caught too, not only a prefix
    // typo (INTUITT_CLIENT_ID); every such key must be a real registry env name.
    const known = new Set(configs.flatMap(([, c]) => [c.clientIdEnv, c.clientSecretEnv]));
    // Non-OAuth CLIENT creds that legitimately live in the same file (the Infisical
    // machine identity), so they are not orphaned OAuth keys.
    const allowed = new Set(["INFISICAL_CLIENT_ID", "INFISICAL_CLIENT_SECRET"]);
    const declared = [...text.matchAll(/^\s*#?\s*([A-Z0-9_]+_CL[A-Z]+_(?:ID|SECRET))=/gm)].map((m) => m[1]);
    const orphaned = [...new Set(declared)].filter((k) => k !== undefined && !known.has(k) && !allowed.has(k));
    expect(orphaned, `Unknown *_CLIENT_* keys in .env.example (not in OAUTH_CONFIG): ${orphaned.join(", ")}`).toEqual([]);
  });
});
