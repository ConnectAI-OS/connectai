// Proves the golden harness runs green against a conformant connector. This FakeConnector is also the
// reference shape the codegen template emits: a DI-injected class implementing the four Connector
// methods, returning AppResult, rejecting unsupported kinds, and emitting contract-conformant
// LakeRecords with the required rawChunks carrier.

import { err, ok, type AppResult } from "@connectai/result";
import type {
  Connector,
  CapabilityDescriptor,
  LakeRecord,
  ReadResult,
  ActionOutcome,
  ConnectionStatus,
  ReadQuery,
  ConnectorAction,
} from "@connectai/connectors-core";
import { runConnectorContractTests } from "../src/harness.js";

class FakeConnector implements Connector {
  capabilities(): CapabilityDescriptor {
    return {
      connectorId: "fake",
      provider: "FAKE",
      reads: ["email.thread"],
      actions: ["email.send"],
      scopes: ["fake.read", "fake.send"],
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
    if (query.kind !== "email.thread") {
      return err({ code: "FAKE_READ_KIND_UNSUPPORTED", message: `cannot read '${query.kind}'`, statusHint: 400 });
    }
    const record: LakeRecord = {
      connectorId: "fake",
      kind: "email.thread",
      derived: "Email thread with 2 message(s) (1 inbound, 1 outbound).",
      breadcrumb: {
        provider: "FAKE",
        externalId: "thread-123",
        permalink: "https://example.com/thread-123",
      },
      occurredAt: new Date("2026-01-01T00:00:00.000Z"),
      participantsHash: "b".repeat(64),
      rawChunks: [],
    };
    return ok({ records: [record], nextCursor: "wm-1" });
  }

  async act(action: ConnectorAction): Promise<AppResult<ActionOutcome>> {
    if (action.kind !== "email.send") {
      return err({ code: "FAKE_ACT_KIND_UNSUPPORTED", message: `cannot act '${action.kind}'`, statusHint: 400 });
    }
    return ok({ status: "SUBMITTED", externalId: "thread-123" });
  }

  async healthCheck(): Promise<AppResult<ConnectionStatus>> {
    return ok({ state: "HEALTHY" });
  }
}

runConnectorContractTests({
  makeConnector: () => new FakeConnector(),
  expect: { connectorId: "fake", reads: ["email.thread"], actions: ["email.send"] },
  reads: [
    {
      name: "default mailbox read",
      query: { kind: "email.thread", workspaceId: "w1", providerAccountId: "a1" },
      knownForbiddenStrings: ["jane@example.com", "Jane Doe", "Q3 numbers"],
      minRecords: 1,
    },
  ],
  acts: [
    {
      name: "send a reply",
      action: {
        kind: "email.send",
        workspaceId: "w1",
        providerAccountId: "a1",
        externalConversationId: "thread-123",
        body: "Thanks, will do.",
      },
      expectStatus: "SUBMITTED",
    },
  ],
  negativePrivacyCases: [
    {
      name: "an email leaked into derived",
      records: [
        {
          connectorId: "fake",
          kind: "email.thread",
          derived: "Reply from jane@example.com about the invoice.",
          breadcrumb: { provider: "FAKE", externalId: "thread-9", permalink: "https://example.com/thread-9" },
          occurredAt: null,
          rawChunks: [],
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
  ],
});
