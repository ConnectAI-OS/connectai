// Unit guard: the seeded ConnectorType CATALOG must cover EVERY connector key the OAuth connect
// callback can resolve a brain Connection by. The callback does
//   connectorType.findUnique({ where: { key: brainConnectorKeyForProvider(provider) } })
// and, if the row is absent, creates NO brain Connection (the source silently never syncs). So a
// provider whose brain key is missing from the catalog is a connect-time dead end. This test fails the
// build if a provider's brain key (or any CONNECTOR_ID_TO_PROVIDER key) is not in CONNECTOR_CATALOG_ROWS,
// catching the drift BEFORE it ships. No em dashes (CLAUDE.md).
import { describe, expect, it } from "vitest";
import { CONNECTOR_CATALOG_ROWS, ExternalProvider } from "@connectai/database";
import { brainConnectorKeyForProvider } from "../../src/application/services/connections/health-check.js";
import { CONNECTOR_ID_TO_PROVIDER } from "../../src/application/services/query/connection-context.js";

const catalogKeys = new Set(CONNECTOR_CATALOG_ROWS.map((r) => r.key));

describe("connector catalog parity (connect-time brain Connection creation)", () => {
  it("seeds a ConnectorType for EVERY provider's brain key (brainConnectorKeyForProvider)", () => {
    for (const provider of Object.values(ExternalProvider)) {
      const key = brainConnectorKeyForProvider(provider);
      expect(catalogKeys.has(key), `provider ${provider} -> brain key "${key}" has no seeded ConnectorType`).toBe(true);
    }
  });

  it("seeds a ConnectorType for EVERY CONNECTOR_ID_TO_PROVIDER key (the connection-context join keys)", () => {
    for (const key of Object.keys(CONNECTOR_ID_TO_PROVIDER)) {
      expect(catalogKeys.has(key), `connection-context key "${key}" has no seeded ConnectorType`).toBe(true);
    }
  });

  it("uses only lowercase + underscore keys (the seeded ConnectorType.key convention, never a hyphen)", () => {
    for (const key of catalogKeys) {
      expect(key, `catalog key "${key}" must be lowercase + underscore`).toMatch(/^[a-z0-9_]+$/);
    }
  });
});
