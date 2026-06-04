// Unit: the connector-verdict -> DB-enum mapping (M6, the two-ConnectionStatus
// footgun). Pins that each connector-level verdict maps to the RIGHT durable DB
// enum in the ONE mapping point (mapConnectorVerdictToDb), and that ERROR is NOT a
// re-auth signal (keeps prior status, only records lastError).

import { describe, expect, it } from "vitest";
import { ConnectionStatus as DbConnectionStatus } from "@connectai/database";
import {
  mapConnectorBuildFailureToDb,
  mapConnectorVerdictToDb,
} from "../../src/application/services/connections/health-check.js";

describe("connector verdict -> DB ConnectionStatus mapping (the footgun)", () => {
  it("HEALTHY -> READY, clears lastError", () => {
    const r = mapConnectorVerdictToDb({ state: "HEALTHY" });
    expect(r.dbStatus).toBe(DbConnectionStatus.READY);
    expect(r.lastError).toBeNull();
  });

  it("ACTION_REQUIRED -> ACTION_REQUIRED, records the re-auth reason", () => {
    const r = mapConnectorVerdictToDb({
      state: "ACTION_REQUIRED",
      reason: "Calendar token refresh failed (invalid_grant); re-authorize the connection.",
    });
    expect(r.dbStatus).toBe(DbConnectionStatus.ACTION_REQUIRED);
    expect(r.lastError).toContain("re-authorize");
  });

  it("ERROR is NOT a re-auth signal: keep prior status (null), only record lastError", () => {
    const r = mapConnectorVerdictToDb({ state: "ERROR", reason: "upstream 503" });
    // dbStatus null means "leave the prior status untouched" (no needless reconnect nag).
    expect(r.dbStatus).toBeNull();
    expect(r.lastError).toBe("upstream 503");
  });

  it("the DB enum it maps onto never overlaps the connector union beyond ACTION_REQUIRED", () => {
    // A guard the footgun note calls out: the two enums share only ACTION_REQUIRED.
    // The mapping must only ever emit DB enum values, never a connector state string.
    const dbValues = new Set<unknown>(Object.values(DbConnectionStatus));
    for (const verdict of [
      { state: "HEALTHY" } as const,
      { state: "ACTION_REQUIRED", reason: "x" } as const,
      { state: "ERROR", reason: "y" } as const,
    ]) {
      const r = mapConnectorVerdictToDb(verdict);
      if (r.dbStatus !== null) expect(dbValues.has(r.dbStatus)).toBe(true);
    }
  });
});

describe("connector build failure -> DB ConnectionStatus mapping", () => {
  it("maps missing HubSpot scopes to ACTION_REQUIRED", () => {
    const r = mapConnectorBuildFailureToDb("HUBSPOT", {
      code: "HUBSPOT_SCOPE_MISSING",
      message: "missing scopes",
      statusHint: 412,
    });
    expect(r.dbStatus).toBe(DbConnectionStatus.ACTION_REQUIRED);
    expect(r.lastError).toBe("health probe requires reconnect (HUBSPOT_SCOPE_MISSING)");
  });

  it("maps HubSpot revoked refresh tokens to ACTION_REQUIRED", () => {
    const r = mapConnectorBuildFailureToDb("HUBSPOT", {
      code: "HUBSPOT_REFRESH_RECONNECT_REQUIRED",
      message: "reconnect",
      statusHint: 412,
    });
    expect(r.dbStatus).toBe(DbConnectionStatus.ACTION_REQUIRED);
    expect(r.lastError).toBe("health probe requires reconnect (HUBSPOT_REFRESH_RECONNECT_REQUIRED)");
  });

  it("does not promote already non-ready HubSpot accounts", () => {
    const r = mapConnectorBuildFailureToDb("HUBSPOT", {
      code: "PROVIDER_ACCOUNT_NOT_READY",
      message: "not ready",
      statusHint: 412,
    });
    expect(r.dbStatus).toBeNull();
    expect(r.lastError).toBe("health probe could not build connector (PROVIDER_ACCOUNT_NOT_READY)");
  });

  it("keeps transient HubSpot build failures at prior status", () => {
    const r = mapConnectorBuildFailureToDb("HUBSPOT", {
      code: "OAUTH_REFRESH_FAILED",
      message: "token endpoint unavailable",
      statusHint: 502,
    });
    expect(r.dbStatus).toBeNull();
    expect(r.lastError).toBe("health probe could not build connector (OAUTH_REFRESH_FAILED)");
  });
});
