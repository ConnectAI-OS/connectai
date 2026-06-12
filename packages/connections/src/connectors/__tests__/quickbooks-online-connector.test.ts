// QuickBooks Online connector contract test: the golden harness plus an offline fixture client.
// No network. GOVERNED-RAW (database rules section 2): the human-readable transaction text (memo /
// description / customer + vendor names / line text / document number) is carried durably, but ONLY
// on rawChunks. The knownForbiddenStrings list proves none of that raw leaks OUTSIDE rawChunks (the
// lint exempts the rawChunks subtree), and the governed-raw block below proves it is recoverable
// from rawChunks with contiguous seq and absent everywhere else.

import { describe, it, expect } from "vitest";
import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import { lintLakeRecords } from "@connectai/connector-factory";
import {
  QuickBooksOnlineConnector,
  amountClass,
  type QuickBooksOnlineClient,
} from "../quickbooks-online-connector.js";

// Raw values the connector consumes. None may appear in any returned LakeRecord OUTSIDE rawChunks.
const INVOICE_RAW =
  "Customer Alice Example alice@example.com billing address 1 Main St line text Implementation services private memo tax id 12-3456789 card Visa 4242";
const BILLPAYMENT_RAW =
  "Vendor Supply Co payee@example.com check number 1005 account ending 1111 bill memo";
// Distinctive substrings we expect to recover from rawChunks (a planted memo + a planted description).
const INVOICE_MEMO = "Implementation services";
const INVOICE_PRIVATE_MEMO = "private memo";

function fixtureClient(): QuickBooksOnlineClient {
  return {
    async listTransactions() {
      return ok({
        items: [
          {
            externalId: "Invoice:9001",
            transactionType: "Invoice",
            status: "OPEN",
            amount: 1200.5,
            balance: 450.25,
            currency: "USD",
            occurredAt: new Date("2026-05-15T00:00:00.000Z"),
            updatedAt: new Date("2026-05-16T12:00:00.000Z"),
            participantHandles: ["customer-ref-42"],
            rawText: INVOICE_RAW,
          },
          {
            externalId: "BillPayment:9002",
            transactionType: "BillPayment",
            status: "PAID",
            amount: 300,
            currency: "USD",
            occurredAt: new Date("2026-05-18T00:00:00.000Z"),
            updatedAt: new Date("2026-05-18T01:00:00.000Z"),
            participantHandles: ["vendor-ref-7"],
            rawText: BILLPAYMENT_RAW,
          },
        ],
        nextCursor: "2026-05-18T01:00:00.000Z",
      });
    },
    async ping() {
      return ok("realm-123");
    },
  };
}

runConnectorContractTests({
  makeConnector: () => new QuickBooksOnlineConnector({ client: fixtureClient() }),
  expect: { connectorId: "quickbooks-online", reads: ["payment"], actions: [] },
  reads: [
    {
      name: "default read keeps raw OUT of every non-rawChunks field",
      query: { kind: "payment", workspaceId: "w1", providerAccountId: "a1" },
      knownForbiddenStrings: [
        "Alice Example",
        "alice@example.com",
        "1 Main St",
        "Implementation services",
        "private memo",
        "12-3456789",
        "Visa 4242",
        "Supply Co",
        "payee@example.com",
        "account ending 1111",
        // GOVERNED-RAW (database rules section 2): the EXACT amount and open balance are sensitive and
        // must NOT appear verbatim in derived (or any non-rawChunks field). The default synth buckets
        // them to a CLASS; these literals (and the .toFixed(2) renderings of the same figures) must
        // never surface. This case fails red if the pre-fix literal-amount synth returns.
        "1200.50",
        "450.25",
        "1200.5",
      ],
      minRecords: 2,
    },
  ],
  negativePrivacyCases: [
    {
      name: "a customer email leaked into derived",
      records: [
        {
          connectorId: "quickbooks-online",
          kind: "payment",
          derived: "Invoice from alice@example.com is overdue.",
          breadcrumb: { provider: "QUICKBOOKS_ONLINE", externalId: "Invoice:leaky" },
          occurredAt: null,
          rawChunks: [],
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
  ],
});

describe("QuickBooksOnlineConnector.read (governed raw)", () => {
  it("emits the transaction rawText on rawChunks (recoverable) and NOWHERE else; lint passes raw-in-rawChunks but reds raw in derived", async () => {
    const connector = new QuickBooksOnlineConnector({ client: fixtureClient() });
    const result = await connector.read({
      kind: "payment",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;

    // GOVERNED-RAW: the memo / description / names / line text ARE carried durably, but ONLY on rawChunks.
    const { rawChunks, ...nonRaw } = record;
    expect(rawChunks).toBeDefined();
    expect(rawChunks!.length).toBeGreaterThanOrEqual(1);
    const reconstructed = rawChunks!.map((c) => c.text).join("");
    expect(reconstructed).toContain(INVOICE_MEMO);
    expect(reconstructed).toContain(INVOICE_PRIVATE_MEMO);
    rawChunks!.forEach((c, i) => expect(c.seq).toBe(i));

    // The raw memo / description / email / id appear NOWHERE outside rawChunks.
    const serializedNonRaw = JSON.stringify(nonRaw);
    expect(serializedNonRaw).not.toContain(INVOICE_MEMO);
    expect(serializedNonRaw).not.toContain(INVOICE_PRIVATE_MEMO);
    expect(serializedNonRaw).not.toContain("alice@example.com");
    expect(serializedNonRaw).not.toContain("Alice Example");

    // The lint PASSES the governed-raw record (raw only in rawChunks)...
    const clean = lintLakeRecords([record], {
      knownForbiddenStrings: [INVOICE_MEMO, INVOICE_PRIVATE_MEMO],
    });
    expect(clean).toHaveLength(0);
    // ...but REDS raw planted into derived (negative control).
    const leaked = { ...record, derived: `Leaked: ${INVOICE_MEMO}` };
    const violations = lintLakeRecords([leaked], { knownForbiddenStrings: [INVOICE_MEMO] });
    expect(violations.map((v) => v.rule)).toContain("VERBATIM_LEAK");
    expect(violations.some((v) => v.field === "derived")).toBe(true);
  });

  it("DEFAULT synthesize (the shipped live path) buckets the exact amount and balance out of derived", async () => {
    // The live factory (quickbooks-online/server.ts) and resolve-live-connector.ts QUICKBOOKS_ONLINE
    // branch wire the connector with NO injected synthesize, so production runs defaultSynthesize.
    // This proves the SHIPPED default path satisfies the governed-raw guarantee: the exact amount
    // (1200.50) and open balance (450.25) never reach the durable `derived` line (or any non-rawChunks
    // field); they are bucketed to an amount CLASS, and the exact figures live only on the structured
    // numeric fields for a future injected model synth. Fails red if the literal-amount synth returns.
    const connector = new QuickBooksOnlineConnector({ client: fixtureClient() }); // no synthesize -> default
    const result = await connector.read({
      kind: "payment",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const invoice = result.data.records[0]!;

    // The exact amount / balance are bucketed, not emitted verbatim, ANYWHERE on the record.
    const nonRaw = { ...invoice, rawChunks: undefined };
    const serializedNonRaw = JSON.stringify(nonRaw);
    for (const literal of ["1200.50", "1200.5", "450.25"]) {
      expect(serializedNonRaw).not.toContain(literal);
      expect(invoice.derived).not.toContain(literal);
    }
    // No full ISO timestamp leaks into derived either (LOW finding): only the YYYY-MM-DD date line.
    expect(invoice.derived).not.toContain("2026-05-16T12:00:00.000Z");

    // ...and the default line is still a coherent synthesized summary that carries the amount CLASS
    // (1200.50 >= 1000 => large; 450.25 < 1000 => standard) plus the transaction signals.
    expect(invoice.derived).toMatch(/^QuickBooks Online Invoice; /);
    expect(invoice.derived).toContain("status OPEN");
    expect(invoice.derived).toContain(`amount ${amountClass(1200.5)} (USD)`); // large (USD)
    expect(invoice.derived).toContain(`open balance ${amountClass(450.25)} (USD)`); // standard (USD)
    expect(invoice.derived).toContain("transaction date 2026-05-15");
  });

  it("amountClass buckets at the documented 1000 boundary", () => {
    expect(amountClass(999.99)).toBe("standard");
    expect(amountClass(1000)).toBe("large");
    expect(amountClass(1200.5)).toBe("large");
    expect(amountClass(-2000)).toBe("large"); // magnitude-based (refunds / negative lines)
  });

  it("emits an empty rawChunks array for a transaction with no human-readable text", async () => {
    const emptyRawClient: QuickBooksOnlineClient = {
      async listTransactions() {
        return ok({
          items: [
            {
              externalId: "Payment:9100",
              transactionType: "Payment",
              status: "POSTED",
              amount: 500,
              currency: "USD",
              occurredAt: new Date("2026-05-20T00:00:00.000Z"),
              participantHandles: ["customer-ref-99"],
              // No memo / note / names / line text: an amount-only payment.
              rawText: "",
            },
          ],
        });
      },
      async ping() {
        return ok("realm-123");
      },
    };
    const connector = new QuickBooksOnlineConnector({ client: emptyRawClient });
    const result = await connector.read({
      kind: "payment",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;
    // No human-readable text -> rawChunks is an empty array now (the key is always present), so an amount-only
    // transaction never adds an empty raw substrate row.
    expect(record.rawChunks).toEqual([]);
    // Derived synthesis still runs over the non-raw view (the amount-only fact survives).
    expect(record.derived.length).toBeGreaterThan(0);
  });
});
