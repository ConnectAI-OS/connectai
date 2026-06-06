// QuickBooks Online connector. GOVERNED-RAW (database rules section 2, allowed durable: chunked raw
// provider content): a transaction's human-readable text (memo / private note / customer memo,
// line-item descriptions, customer / vendor / payment-method names, billing + shipping address lines,
// the document number) is carried durably, but ONLY token-windowed onto LakeRecord.rawChunks via the
// shared windowRawText. Pure numeric amounts / balances / account ledger codes / provider ids stay off
// rawChunks; raw stays off every NON-rawChunks field (the derived line is synthesized from the raw-free
// transaction view, breadcrumb is provider + externalId, participants are opaque ref handles + hash).
import { err, ok, type AppResult } from "@connectai/result";
import type {
  ActionOutcome,
  CapabilityDescriptor,
  ConnectionStatus,
  Connector,
  ConnectorAction,
  LakeRecord,
  ReadQuery,
  ReadResult,
  ReadWindow,
} from "@connectai/connectors-core";
import { hashParticipants } from "./privacy.js";
import { normalizeGrantedScopes } from "./connector-helpers.js";
import { windowRawText } from "./raw-window.js";

const QUICKBOOKS_ONLINE_CONNECTOR_ID = "quickbooks-online";
const QUICKBOOKS_ONLINE_PROVIDER = "QUICKBOOKS_ONLINE";
export const QUICKBOOKS_ONLINE_ACCOUNTING_SCOPES = [
  "com.intuit.quickbooks.accounting",
] as const;

export type QuickBooksOnlineTransactionType =
  | "Invoice"
  | "Bill"
  | "Payment"
  | "BillPayment"
  | "Purchase"
  | "SalesReceipt"
  | "RefundReceipt"
  | "CreditMemo";

export interface QuickBooksOnlineTransaction {
  externalId: string;
  transactionType: QuickBooksOnlineTransactionType;
  status: string;
  amount?: number;
  balance?: number;
  currency?: string;
  occurredAt: Date | null;
  updatedAt?: Date | null;
  participantHandles: string[];
  // GOVERNED-RAW (database rules section 2, allowed durable: chunked raw provider content):
  // the human-readable text the connector holds for this transaction (memo / private note /
  // customer memo, line-item descriptions, customer / vendor / payment-method names, billing
  // address lines, the document number). This is carried verbatim ONLY onto LakeRecord.rawChunks
  // via windowRawText; it is deliberately kept OUT of the synthesis input (see
  // QuickBooksOnlineSynthesisTransaction) so it can never leak into the derived line.
  rawText?: string;
}

export type QuickBooksOnlineSynthesisTransaction = Omit<
  QuickBooksOnlineTransaction,
  "rawText"
>;

export interface QuickBooksOnlineClient {
  listTransactions(args: {
    window?: ReadWindow;
  }): Promise<
    AppResult<{
      items: QuickBooksOnlineTransaction[];
      nextCursor?: string;
      cursorReset?: boolean;
    }>
  >;
  ping(): Promise<AppResult<string>>;
}

export type QuickBooksOnlineSynthesize = (input: {
  transaction: QuickBooksOnlineSynthesisTransaction;
}) => string | Promise<string>;

const defaultSynthesize: QuickBooksOnlineSynthesize = ({ transaction }) => {
  const facts = [
    `QuickBooks Online ${transaction.transactionType}`,
    `status ${transaction.status || "UNKNOWN"}`,
  ];
  if (typeof transaction.amount === "number") {
    facts.push(`amount ${formatMoney(transaction.amount, transaction.currency)}`);
  }
  if (typeof transaction.balance === "number") {
    facts.push(`open balance ${formatMoney(transaction.balance, transaction.currency)}`);
  }
  if (transaction.occurredAt) {
    facts.push(`transaction date ${transaction.occurredAt.toISOString().slice(0, 10)}`);
  }
  if (transaction.updatedAt) {
    facts.push(`updated ${transaction.updatedAt.toISOString()}`);
  }
  return `${facts.join("; ")}.`;
};

export type QuickBooksOnlineConnectorDeps = {
  client?: QuickBooksOnlineClient;
  scopes?: string | readonly string[];
  synthesize?: QuickBooksOnlineSynthesize;
};

function formatMoney(amount: number, currency: string | undefined): string {
  const formatted = Number.isFinite(amount) ? amount.toFixed(2) : "0.00";
  return currency ? `${formatted} ${currency}` : formatted;
}

function notIntegrated(operation: string): AppResult<never> {
  return err({
    code: "QUICKBOOKS_ONLINE_CONNECTOR_NOT_INTEGRATED",
    message: `${operation} is not configured for this connector context`,
    statusHint: 501,
  });
}

function toSynthesisTransaction(
  transaction: QuickBooksOnlineTransaction,
): QuickBooksOnlineSynthesisTransaction {
  return {
    externalId: transaction.externalId,
    transactionType: transaction.transactionType,
    status: transaction.status,
    occurredAt: transaction.occurredAt,
    participantHandles: [...transaction.participantHandles],
    ...(typeof transaction.amount === "number" ? { amount: transaction.amount } : {}),
    ...(typeof transaction.balance === "number" ? { balance: transaction.balance } : {}),
    ...(transaction.currency ? { currency: transaction.currency } : {}),
    ...(transaction.updatedAt ? { updatedAt: transaction.updatedAt } : {}),
  };
}

export class QuickBooksOnlineConnector implements Connector {
  constructor(private readonly deps: QuickBooksOnlineConnectorDeps = {}) {}

  capabilities(): CapabilityDescriptor {
    return {
      connectorId: QUICKBOOKS_ONLINE_CONNECTOR_ID,
      provider: QUICKBOOKS_ONLINE_PROVIDER,
      reads: ["payment"],
      actions: [],
      scopes: normalizeGrantedScopes(
        this.deps.scopes,
        QUICKBOOKS_ONLINE_ACCOUNTING_SCOPES,
      ),
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
    if (query.kind !== "payment") {
      return err({
        code: "QUICKBOOKS_ONLINE_READ_KIND_UNSUPPORTED",
        message: `QuickBooksOnlineConnector cannot read kind '${query.kind}'`,
        statusHint: 400,
      });
    }
    if (!this.deps.client) return notIntegrated("QuickBooks Online read");

    const listed = await this.deps.client.listTransactions({ window: query.window });
    if (!listed.ok) return listed;

    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const records: LakeRecord[] = [];

    for (const transaction of listed.data.items) {
      // GOVERNED-RAW: derived is synthesized from the NON-raw transaction view (toSynthesisTransaction
      // drops rawText), so the raw text can never reach the derived line.
      const derived = await synthesize({
        transaction: toSynthesisTransaction(transaction),
      });
      // The human-readable transaction text (memo / description / names / line text) is token-windowed
      // onto rawChunks (database rules section 2, allowed durable: chunked raw provider content) via the
      // shared windowRawText. Omitted when the transaction carries no human-readable text.
      const rawChunks = windowRawText(transaction.rawText ?? "");
      const participantsHash = hashParticipants(transaction.participantHandles);

      records.push({
        connectorId: QUICKBOOKS_ONLINE_CONNECTOR_ID,
        kind: "payment",
        derived,
        breadcrumb: {
          provider: QUICKBOOKS_ONLINE_PROVIDER,
          externalId: transaction.externalId,
        },
        occurredAt: transaction.occurredAt,
        ...(participantsHash ? { participantsHash } : {}),
        ...(rawChunks.length > 0 ? { rawChunks } : {}),
      });
    }

    return ok({
      records,
      nextCursor: listed.data.nextCursor,
      ...(listed.data.cursorReset ? { cursorReset: true } : {}),
    });
  }

  async act(action: ConnectorAction): Promise<AppResult<ActionOutcome>> {
    return err({
      code: "QUICKBOOKS_ONLINE_ACT_UNSUPPORTED",
      message: `QuickBooksOnlineConnector is read-only and cannot act on kind '${action.kind}'`,
      statusHint: 400,
    });
  }

  async healthCheck(): Promise<AppResult<ConnectionStatus>> {
    if (!this.deps.client) return notIntegrated("QuickBooks Online health check");
    const probe = await this.deps.client.ping();
    if (probe.ok) return ok({ state: "HEALTHY" });
    const reauth =
      probe.error.code === "QUICKBOOKS_ONLINE_UNAUTHORIZED" ||
      probe.error.code === "QUICKBOOKS_ONLINE_FORBIDDEN";
    if (reauth) {
      return ok({
        state: "ACTION_REQUIRED",
        reason: `QuickBooks Online auth check failed (${probe.error.code}); re-authorize the connection.`,
      });
    }
    return ok({
      state: "ERROR",
      reason: `QuickBooks Online auth check error (${probe.error.code}).`,
    });
  }
}
