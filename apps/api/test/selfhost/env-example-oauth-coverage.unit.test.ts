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

  it("documents each connector's redirect slug (the OAUTH_CONFIG key)", () => {
    // The redirect URL is ${PUBLIC_BASE_URL}/oauth/<slug>/callback; the slug is the
    // registry key. Every connectable provider's slug should appear so the operator
    // can register the right redirect URI.
    const missingSlugs = configs
      .map(([provider]) => provider)
      .filter((slug) => !text.includes(slug));
    expect(missingSlugs, `Slugs missing from .env.example: ${missingSlugs.join(", ")}`).toEqual([]);
  });
});
