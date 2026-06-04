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
  invoice: {
    provider: "QUICKBOOKS_ONLINE",
    externalId: "Invoice:9001",
    citationId: "QUICKBOOKS_ONLINE:Invoice:9001",
    text:
      "QuickBooks Online invoice signal: open accounts receivable is 1200.50 USD with 450.25 USD outstanding on 2026-05-15.",
  },
  billPayment: {
    provider: "QUICKBOOKS_ONLINE",
    externalId: "BillPayment:9002",
    citationId: "QUICKBOOKS_ONLINE:BillPayment:9002",
    text:
      "QuickBooks Online bill payment signal: accounts payable cash outflow of 300.00 USD is marked paid on 2026-05-18.",
  },
  cashFact: {
    provider: "QUICKBOOKS_ONLINE",
    externalId: "Fact:quickbooks-cash-may-signal",
    citationId: "QUICKBOOKS_ONLINE:Fact:quickbooks-cash-may-signal",
    text:
      "QuickBooks Online shows 450.25 USD open accounts receivable and 300.00 USD paid cash outflow in May.",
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
