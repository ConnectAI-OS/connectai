// The golden contract-test harness. Every connector package's test file is two lines: import this and
// call runConnectorContractTests(config). The suite is mechanism-agnostic (an ApiConnector and a
// BrowserConnector satisfy the same Connector contract), runs entirely offline against the DI-injected
// fixture connector, and gates the /buildConnector self-merge: a connector that does not pass these
// assertions cannot merge.
//
// The load-bearing assertion is the privacy lint: every emitted LakeRecord is checked for forbidden
// durable fields, and each read case MUST declare knownForbiddenStrings (the raw values that fed
// synthesis) so the lint proves synthesize-and-discard actually discarded. The harness also requires a
// negative privacy fixture, so each connector proves the lint catches its own shape of leak.
//
// SCOPE: this is an offline CODE contract test. It does NOT verify provider provisioning (registering
// the OAuth app, obtaining platform client credentials, app review, plan-tier gating). That is
// out-of-band human work captured in SPEC section 3b and gated by /buildConnector, not here. A green
// harness means the code conforms; it does NOT mean a real connection can be established.

import { describe, it, expect } from "vitest";
import type {
  Connector,
  ReadQuery,
  ConnectorAction,
  LakeRecord,
} from "@connectai/connectors-core";
import { lintLakeRecords, type PrivacyViolation } from "./privacy-lint.js";

export interface ReadCase {
  name: string;
  query: ReadQuery;
  // REQUIRED and non-empty: the fixture's known raw values (names, emails, subjects, body fragments).
  // The lint asserts none appear verbatim in any string on the record, proving synthesize-and-discard.
  // Proving discard is the load-bearing claim, so an empty list fails the suite.
  knownForbiddenStrings: string[];
  // Minimum records the read must return for this fixture (defaults to 0, i.e. an empty read is fine).
  minRecords?: number;
}

export interface ActCase {
  name: string;
  action: ConnectorAction;
  expectStatus: "SUBMITTED" | "FAILED";
}

// A negative privacy fixture: a record set the connector author KNOWS should trip the lint, with the
// rule it must trip. Required so every connector proves the lint catches its own shape of leak rather
// than trusting the shared self-tests.
export interface NegativePrivacyCase {
  name: string;
  records: LakeRecord[];
  expectRule: PrivacyViolation["rule"];
  knownForbiddenStrings?: string[];
}

export interface ContractTestConfig {
  // A fresh, fully DI-wired connector bound to recorded fixtures (no live network, no live browser).
  makeConnector: () => Connector;
  // What capabilities() must advertise. reads is a SUBSET assertion (each expected read must be
  // present; extra reads are benign added capability). actions is an EXACT assertion (an unadvertised
  // mutation capability is a security surprise, not a benign extra), so list every action.
  expect: {
    connectorId: string;
    reads: string[];
    actions: string[];
  };
  reads: ReadCase[];
  acts?: ActCase[];
  // At least one negative privacy fixture proving the lint fires on this connector's leak shape.
  negativePrivacyCases: NegativePrivacyCase[];
}

// A sentinel kind no connector advertises, used to prove read()/act() reject unsupported kinds.
const UNSUPPORTED_KIND = "__connector_factory_unsupported_kind__";

function assertWellFormed(records: readonly LakeRecord[], connectorId: string, reads: string[]): void {
  for (const record of records) {
    expect(record.connectorId).toBe(connectorId);
    expect(reads).toContain(record.kind);
    expect(typeof record.derived).toBe("string");
    expect(record.derived.length).toBeGreaterThan(0);
    expect(record.breadcrumb.provider.length).toBeGreaterThan(0);
    expect(record.breadcrumb.externalId.length).toBeGreaterThan(0);
    if (record.breadcrumb.permalink !== undefined) {
      expect(() => new URL(record.breadcrumb.permalink as string)).not.toThrow();
    }
    expect(record.occurredAt === null || record.occurredAt instanceof Date).toBe(true);
  }
}

export function runConnectorContractTests(config: ContractTestConfig): void {
  describe(`connector contract: ${config.expect.connectorId}`, () => {
    it("capabilities() advertises the expected connectorId, reads (subset), and actions (exact)", () => {
      const cap = config.makeConnector().capabilities();
      expect(cap.connectorId).toBe(config.expect.connectorId);
      expect(Array.isArray(cap.scopes)).toBe(true);
      for (const read of config.expect.reads) expect(cap.reads).toContain(read);
      expect([...cap.actions].sort()).toEqual([...config.expect.actions].sort());
    });

    it("read() rejects an unsupported kind", async () => {
      const bogus = { kind: UNSUPPORTED_KIND, workspaceId: "w1", providerAccountId: "a1" } as unknown as ReadQuery;
      const result = await config.makeConnector().read(bogus);
      expect(result.ok).toBe(false);
    });

    it("act() rejects an unsupported kind", async () => {
      const bogus = { kind: UNSUPPORTED_KIND, workspaceId: "w1", providerAccountId: "a1" } as unknown as ConnectorAction;
      const result = await config.makeConnector().act(bogus);
      const rejected = !result.ok || result.data.status === "FAILED";
      expect(rejected).toBe(true);
    });

    for (const readCase of config.reads) {
      describe(`read: ${readCase.name}`, () => {
        it("declares a non-empty knownForbiddenStrings", () => {
          expect(readCase.knownForbiddenStrings.length).toBeGreaterThan(0);
        });

        it("returns well-formed LakeRecords that pass the privacy lint", async () => {
          const connector = config.makeConnector();
          const result = await connector.read(readCase.query);
          expect(result.ok).toBe(true);
          if (!result.ok) return;

          // M3 contract: read() returns a ReadResult { records, nextCursor?, cursorReset? }.
          const records = result.data.records;
          expect(Array.isArray(records)).toBe(true);
          expect(records.length).toBeGreaterThanOrEqual(readCase.minRecords ?? 0);
          assertWellFormed(records, config.expect.connectorId, config.expect.reads);

          const violations = lintLakeRecords(records, {
            knownForbiddenStrings: readCase.knownForbiddenStrings,
          });
          expect(violations, JSON.stringify(violations, null, 2)).toHaveLength(0);
        });
      });
    }

    for (const actCase of config.acts ?? []) {
      it(`act: ${actCase.name} resolves to ${actCase.expectStatus}`, async () => {
        const connector = config.makeConnector();
        const result = await connector.act(actCase.action);
        if (actCase.expectStatus === "SUBMITTED") {
          expect(result.ok).toBe(true);
          if (result.ok) {
            expect(result.data.status).toBe("SUBMITTED");
            expect(result.data.externalId).toBeDefined();
          }
        } else {
          const failed = !result.ok || result.data.status === "FAILED";
          expect(failed).toBe(true);
        }
      });
    }

    it("ships at least one negative privacy fixture", () => {
      expect(config.negativePrivacyCases.length).toBeGreaterThan(0);
    });

    for (const negative of config.negativePrivacyCases) {
      it(`negative privacy: ${negative.name} trips ${negative.expectRule}`, () => {
        const violations = lintLakeRecords(negative.records, {
          knownForbiddenStrings: negative.knownForbiddenStrings,
        });
        expect(violations.map((v) => v.rule)).toContain(negative.expectRule);
      });
    }

    it("healthCheck() returns a valid ConnectionStatus", async () => {
      const result = await config.makeConnector().healthCheck();
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(["HEALTHY", "ACTION_REQUIRED", "ERROR"]).toContain(result.data.state);
      }
    });
  });
}
