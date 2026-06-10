// Unit guard: the seeded ConnectorType CATALOG and the api-side connector maps must stay aligned, so a
// provider can never silently misroute or become an unjoinable dead end.
//
// The OAuth callback creates a brain Connection via
//   connectorType.findUnique({ where: { key: brainConnectorKeyForProvider(provider) } })
// and, if the row is absent, creates NO brain Connection (the source silently never syncs). loadFreshness
// joins OAuth sources back via PROVIDER_TO_CONNECTOR_KEY. This test fails the build if any of these maps
// drift: a missing catalog row (connect-time dead end), a NON-INJECTIVE brain key map (the bug where
// DISCORD fell through `default: 'gmail'` and got a Gmail-typed Connection), a catalog row unreachable
// from any provider (typo'd key), or an incomplete PROVIDER_TO_CONNECTOR_KEY (freshness falls back to a
// lowercased guess). No em dashes (CLAUDE.md).
import { describe, expect, it } from "vitest";
import { CONNECTOR_CATALOG_ROWS, ExternalProvider } from "@connectai/database";
import { brainConnectorKeyForProvider } from "../../src/application/services/connections/health-check.js";
import { CONNECTOR_CATALOG, CONNECTOR_ID_TO_PROVIDER, PROVIDER_TO_CONNECTOR_KEY } from "../../src/application/services/query/connection-context.js";

const catalogKeys = new Set(CONNECTOR_CATALOG_ROWS.map((r) => r.key));
const providers = Object.values(ExternalProvider);

describe("connector catalog parity (connect-time brain Connection creation)", () => {
  it("seeds a ConnectorType for EVERY provider's brain key (brainConnectorKeyForProvider)", () => {
    for (const provider of providers) {
      const key = brainConnectorKeyForProvider(provider);
      expect(catalogKeys.has(key), `provider ${provider} -> brain key "${key}" has no seeded ConnectorType`).toBe(true);
    }
  });

  it("maps each provider to a DISTINCT brain key (injective): no provider collapses onto another's key", () => {
    // Guards the DISCORD-style regression: a `default:` fall-through made multiple providers resolve to
    // 'gmail', which the forward-presence check above cannot catch (the collapsed key IS seeded). An
    // injective map means every provider gets its own ConnectorType.
    const seen = new Map<string, ExternalProvider>();
    for (const provider of providers) {
      const key = brainConnectorKeyForProvider(provider);
      const prior = seen.get(key);
      expect(prior, `providers ${prior} and ${provider} both map to brain key "${key}" (non-injective)`).toBeUndefined();
      seen.set(key, provider);
    }
  });

  it("seeds a ConnectorType for EVERY CONNECTOR_ID_TO_PROVIDER key (the connection-context join keys)", () => {
    for (const key of Object.keys(CONNECTOR_ID_TO_PROVIDER)) {
      expect(catalogKeys.has(key), `connection-context key "${key}" has no seeded ConnectorType`).toBe(true);
    }
  });

  it("has NO unreachable catalog row: every seeded key is the brain key of some provider (reverse containment)", () => {
    const reachable = new Set(providers.map((p) => brainConnectorKeyForProvider(p)));
    for (const key of catalogKeys) {
      expect(reachable.has(key), `catalog key "${key}" is seeded but no provider resolves to it (typo or dead row)`).toBe(true);
    }
  });

  it("PROVIDER_TO_CONNECTOR_KEY is total and agrees with brainConnectorKeyForProvider (freshness join key)", () => {
    // loadFreshness uses PROVIDER_TO_CONNECTOR_KEY[provider] to dedupe OAuth sources against brain rows;
    // a missing entry makes it fall back to a lowercased guess that may not match the seeded key.
    for (const provider of providers) {
      const key = PROVIDER_TO_CONNECTOR_KEY[provider];
      expect(key, `provider ${provider} has no PROVIDER_TO_CONNECTOR_KEY entry`).toBeDefined();
      expect(key).toBe(brainConnectorKeyForProvider(provider));
    }
  });

  it("displayName agrees between the seeded catalog and the planner CONNECTOR_CATALOG (one user-facing string)", () => {
    // displayName lives in two places: CONNECTOR_CATALOG_ROWS (seeded into ConnectorType.displayName) and
    // the planner CONNECTOR_CATALOG (used for connect-option copy + freshness reconnect prompts). They must
    // agree, else the DB-seeded name and the name the user sees diverge.
    for (const row of CONNECTOR_CATALOG_ROWS) {
      const provider = CONNECTOR_ID_TO_PROVIDER[row.key];
      expect(provider, `catalog key "${row.key}" has no CONNECTOR_ID_TO_PROVIDER entry`).toBeDefined();
      expect(CONNECTOR_CATALOG[provider!].displayName, `displayName mismatch for "${row.key}"`).toBe(row.displayName);
    }
  });

  it("uses only lowercase + underscore keys (the seeded ConnectorType.key convention, never a hyphen)", () => {
    for (const key of catalogKeys) {
      expect(key, `catalog key "${key}" must be lowercase + underscore`).toMatch(/^[a-z0-9_]+$/);
    }
  });
});
