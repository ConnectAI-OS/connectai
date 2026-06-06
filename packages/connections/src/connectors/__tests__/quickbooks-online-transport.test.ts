// QuickBooks Online transport governed-raw test. Drives a real-shape Intuit QueryResponse through the
// transport's parseTransaction + collectRawText (the functions that actually decide what raw is
// collected), with NO network. GOVERNED-RAW (database rules section 2): the human-readable transaction
// text (memo / private note / customer-memo, line descriptions, customer / vendor / payment-method
// names, address lines, DocNumber) MUST be carried, but pure numeric amounts / balances, account
// ledger CODES (the ref `value`), and provider ids MUST be excluded from rawText (and so from
// rawChunks). The connector-level test injects a synthetic rawText and so cannot prove this; this test
// exercises the extraction itself, adversarially looking for an amount / id / ledger-code leak.

import { describe, it, expect } from "vitest";
import { createQuickBooksOnlineTransport } from "../quickbooks-online/transport.js";

// Distinctive human-readable values that MUST survive into rawChunks.
const PRIVATE_NOTE = "Net 30 follow up with controller";
const CUSTOMER_MEMO = "Thanks for your business";
const CUSTOMER_NAME = "Acme Widgets LLC";
const LINE_DESCRIPTION = "Q2 implementation services";
const ITEM_NAME = "Implementation";
const ACCOUNT_NAME = "Consulting Income";
const ADDRESS_LINE = "500 Market Street";
const DOC_NUMBER = "INV-1042";

// Values that MUST NOT appear in rawChunks: exact amounts, balances, provider ids, account ledger CODE.
const TOTAL_AMT = "8421.37"; // TotalAmt
const BALANCE = "8421.37"; // Balance (same magnitude; assertion below is amount-as-text)
const LINE_AMOUNT = "8421.37"; // Line.Amount
const INTERNAL_ID = "9001"; // Id
const CUSTOMER_REF_VALUE = "58"; // CustomerRef.value (entity id)
const ACCOUNT_REF_VALUE = "79"; // AccountRef.value (the GL / account ledger CODE)
const ITEM_REF_VALUE = "23"; // ItemRef.value

function invoiceRow(): Record<string, unknown> {
  return {
    Id: INTERNAL_ID,
    DocNumber: DOC_NUMBER,
    TxnDate: "2026-05-15",
    TotalAmt: Number(TOTAL_AMT),
    Balance: Number(BALANCE),
    CurrencyRef: { value: "USD", name: "United States Dollar" },
    PrivateNote: PRIVATE_NOTE,
    CustomerMemo: { value: CUSTOMER_MEMO },
    CustomerRef: { value: CUSTOMER_REF_VALUE, name: CUSTOMER_NAME },
    BillAddr: { Line1: ADDRESS_LINE, City: "San Francisco", PostalCode: "94105" },
    Line: [
      {
        Id: "1",
        Amount: Number(LINE_AMOUNT),
        Description: LINE_DESCRIPTION,
        DetailType: "SalesItemLineDetail",
        SalesItemLineDetail: {
          ItemRef: { value: ITEM_REF_VALUE, name: ITEM_NAME },
          UnitPrice: Number(LINE_AMOUNT),
          Qty: 1,
        },
      },
      {
        Id: "2",
        Amount: 0,
        DetailType: "AccountBasedExpenseLineDetail",
        AccountBasedExpenseLineDetail: {
          AccountRef: { value: ACCOUNT_REF_VALUE, name: ACCOUNT_NAME },
        },
      },
    ],
    MetaData: {
      CreateTime: "2026-05-15T00:00:00.000Z",
      LastUpdatedTime: "2026-05-16T12:00:00.000Z",
    },
  };
}

// A fetcher that returns the Invoice row for the Invoice entity query and an empty page for every
// other entity / page, with NO network.
function fixtureFetcher(): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]): Promise<Response> => {
    const url = typeof input === "string" ? input : input.toString();
    // URLSearchParams encodes the query spaces as "+", so "FROM Invoice" -> "FROM+Invoice".
    const decoded = decodeURIComponent(url.replace(/\+/g, "%20"));
    const isInvoiceQuery = /query\?/.test(url) && /FROM Invoice\b/.test(decoded);
    const body = isInvoiceQuery
      ? { QueryResponse: { Invoice: [invoiceRow()], maxResults: 1, totalCount: 1 } }
      : { QueryResponse: {} };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

async function readInvoiceRawText(): Promise<string> {
  const transport = createQuickBooksOnlineTransport({
    accessToken: "test-token",
    realmId: "realm-123",
    fetcher: fixtureFetcher(),
  });
  const listed = await transport.listTransactions({ window: { limit: 5 } });
  expect(listed.ok).toBe(true);
  if (!listed.ok) throw new Error("listTransactions failed");
  const invoice = listed.data.items.find((t) => t.transactionType === "Invoice");
  expect(invoice).toBeDefined();
  return invoice!.rawText ?? "";
}

describe("QuickBooks Online transport collectRawText (governed-raw extraction)", () => {
  it("collects the human-readable transaction text the rawChunks substrate needs", async () => {
    const rawText = await readInvoiceRawText();
    for (const expected of [
      DOC_NUMBER,
      PRIVATE_NOTE,
      CUSTOMER_MEMO,
      CUSTOMER_NAME,
      LINE_DESCRIPTION,
      ITEM_NAME,
      ACCOUNT_NAME,
      ADDRESS_LINE,
    ]) {
      expect(rawText).toContain(expected);
    }
  });

  it("excludes exact amounts, balances, provider ids, and the GL/account ledger code", async () => {
    const rawText = await readInvoiceRawText();
    // Exact monetary amounts / balances / line amounts must never reach the raw substrate.
    expect(rawText).not.toContain(TOTAL_AMT);
    expect(rawText).not.toContain(BALANCE);
    expect(rawText).not.toContain(LINE_AMOUNT);
    // Provider ids and entity ref ids (the account ledger CODE is AccountRef.value) must be excluded;
    // only the human-readable ref NAME is collected.
    expect(rawText).not.toContain(`Invoice:${INTERNAL_ID}`);
    expect(rawText).not.toContain(CUSTOMER_REF_VALUE);
    expect(rawText).not.toContain(ACCOUNT_REF_VALUE);
    expect(rawText).not.toContain(ITEM_REF_VALUE);
  });

  it("parses the non-raw transaction view with amounts/ids OFF rawText", async () => {
    const transport = createQuickBooksOnlineTransport({
      accessToken: "test-token",
      realmId: "realm-123",
      fetcher: fixtureFetcher(),
    });
    const listed = await transport.listTransactions({ window: { limit: 5 } });
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    const invoice = listed.data.items.find((t) => t.transactionType === "Invoice")!;
    // The numeric amount / balance live on dedicated numeric fields (used only by synthesis, never
    // windowed into rawChunks), and the externalId carries the provider id (breadcrumb, not raw).
    expect(invoice.amount).toBe(Number(TOTAL_AMT));
    expect(invoice.balance).toBe(Number(BALANCE));
    expect(invoice.externalId).toBe(`Invoice:${INTERNAL_ID}`);
  });
});
