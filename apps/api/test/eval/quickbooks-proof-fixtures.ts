export interface QuickBooksProofRecord {
  provider: "QUICKBOOKS_ONLINE" | "GMAIL" | "GOOGLE_CALENDAR";
  externalId: string;
  citationId: string;
  text: string;
}

export interface QuickBooksProofCase {
  name: "quickbooks-only-query-proof" | "mixed-data-query-proof";
  question: string;
  requiredProviders: QuickBooksProofRecord["provider"][];
  requiredCitationIds: string[];
  records: QuickBooksProofRecord[];
}

export interface ProofValidation {
  ok: boolean;
  missingCitations: string[];
  missingProviders: string[];
}

export const quickBooksProofRecords = {
  // GOVERNED-RAW (database rules section 2): these model the DERIVED company-brain layer the proof
  // queries over, so they mirror the connector's class-bucketed derived line (amount CLASS, never the
  // exact figure). The exact monetary amounts live only on the structured numeric fields / rawChunks,
  // never in derived text.
  invoice: {
    provider: "QUICKBOOKS_ONLINE",
    externalId: "Invoice:9001",
    citationId: "QUICKBOOKS_ONLINE:Invoice:9001",
    text:
      "QuickBooks Online invoice signal: open accounts receivable is a large amount (USD) with a standard open balance (USD) outstanding on 2026-05-15.",
  },
  billPayment: {
    provider: "QUICKBOOKS_ONLINE",
    externalId: "BillPayment:9002",
    citationId: "QUICKBOOKS_ONLINE:BillPayment:9002",
    text:
      "QuickBooks Online bill payment signal: a standard accounts payable cash outflow (USD) is marked paid on 2026-05-18.",
  },
  cashFact: {
    provider: "QUICKBOOKS_ONLINE",
    externalId: "Fact:quickbooks-cash-may-signal",
    citationId: "QUICKBOOKS_ONLINE:Fact:quickbooks-cash-may-signal",
    text:
      "QuickBooks Online shows a standard open accounts receivable (USD) and a standard paid cash outflow (USD) in May.",
  },
  offsiteEmail: {
    provider: "GMAIL",
    externalId: "acme-thread-offsite",
    citationId: "GMAIL:acme-thread-offsite",
    text:
      "The team discussed logistics for the Q3 board offsite, including the agenda and travel plans.",
  },
  offsiteCalendar: {
    provider: "GOOGLE_CALENDAR",
    externalId: "acme-event-offsite",
    citationId: "GOOGLE_CALENDAR:acme-event-offsite",
    text:
      "A calendar event for the Q3 board offsite is scheduled, a leadership planning session with several attendees.",
  },
} as const satisfies Record<string, QuickBooksProofRecord>;

export const quickBooksProofCases: QuickBooksProofCase[] = [
  {
    name: "quickbooks-only-query-proof",
    question: "What does QuickBooks show about AR, AP, and cash signals?",
    requiredProviders: ["QUICKBOOKS_ONLINE"],
    requiredCitationIds: [
      quickBooksProofRecords.invoice.citationId,
      quickBooksProofRecords.billPayment.citationId,
    ],
    records: [
      quickBooksProofRecords.invoice,
      quickBooksProofRecords.billPayment,
      quickBooksProofRecords.cashFact,
    ],
  },
  {
    name: "mixed-data-query-proof",
    question: "What do we know about the Q3 board offsite and QuickBooks cash signals?",
    requiredProviders: ["QUICKBOOKS_ONLINE", "GMAIL", "GOOGLE_CALENDAR"],
    requiredCitationIds: [
      quickBooksProofRecords.invoice.citationId,
      quickBooksProofRecords.offsiteEmail.citationId,
      quickBooksProofRecords.offsiteCalendar.citationId,
    ],
    records: [
      quickBooksProofRecords.invoice,
      quickBooksProofRecords.offsiteEmail,
      quickBooksProofRecords.offsiteCalendar,
    ],
  },
];

export const quickBooksKnownForbiddenStrings = [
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
  // GOVERNED-RAW (database rules section 2): the EXACT monetary figures must NOT appear in the derived
  // fixture text; the derived layer carries the amount CLASS only. Guards against a regression to
  // literal amounts in the proof's derived records.
  "1200.50",
  "450.25",
  "300.00",
];

export function validateQuickBooksProofAnswer(
  proofCase: QuickBooksProofCase,
  answer: string,
): ProofValidation {
  const missingCitations = proofCase.requiredCitationIds.filter(
    (citationId) => !answer.includes(`[${citationId}]`),
  );
  const missingProviders = proofCase.requiredProviders.filter(
    (provider) => !answer.includes(`[${provider}:`),
  );
  return {
    ok: missingCitations.length === 0 && missingProviders.length === 0,
    missingCitations,
    missingProviders,
  };
}
