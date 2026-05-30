import {
  apiResponseSchema,
  answerEnvelopeSchema,
  brainFactSchema,
  brainUpdateProposalSchema,
  connectionSummarySchema,
  insightActionCardSchema,
  ledgerEntrySchema,
  liveWorkItemSchema,
  procedureVersionSchema,
  workspaceSummarySchema,
  type AnswerEnvelope,
  type ApiError,
  type ApiResponse,
  type BrainFact,
  type BrainUpdateProposal,
  type ConnectionSummary,
  type InsightActionCard,
  type LedgerEntry,
  type LiveWorkItem,
  type ProcedureVersion,
  type WorkspaceSummary
} from "@cobrain/contracts";
import {
  mockAnswer,
  mockBrainFacts,
  mockBrainUpdateProposals,
  mockConnections,
  mockInsightCards,
  mockLedgerEntries,
  mockLiveWorkItems,
  mockProcedureVersions,
  mockWorkspaceSummary
} from "@cobrain/fixtures";
import { z } from "zod";

export interface CoBrainApiClient {
  getWorkspaceSummary(): Promise<WorkspaceSummary>;
  listConnections(): Promise<ConnectionSummary[]>;
  getSampleAnswer(): Promise<AnswerEnvelope>;
  listInsightCards(): Promise<InsightActionCard[]>;
  listLedgerEntries(): Promise<LedgerEntry[]>;
  listBrainFacts(): Promise<BrainFact[]>;
  listProcedureVersions(): Promise<ProcedureVersion[]>;
  listBrainUpdateProposals(): Promise<BrainUpdateProposal[]>;
  listLiveWorkItems(): Promise<LiveWorkItem[]>;
}

export class ApiClientError extends Error {
  readonly code: string;
  readonly details?: unknown;

  constructor(error: ApiError) {
    super(error.message);
    this.name = "ApiClientError";
    this.code = error.code;
    this.details = error.details;
  }
}

export function createMockApiClient(): CoBrainApiClient {
  return {
    async getWorkspaceSummary() {
      return mockWorkspaceSummary;
    },
    async listConnections() {
      return mockConnections;
    },
    async getSampleAnswer() {
      return mockAnswer;
    },
    async listInsightCards() {
      return mockInsightCards;
    },
    async listLedgerEntries() {
      return mockLedgerEntries;
    },
    async listBrainFacts() {
      return mockBrainFacts;
    },
    async listProcedureVersions() {
      return mockProcedureVersions;
    },
    async listBrainUpdateProposals() {
      return mockBrainUpdateProposals;
    },
    async listLiveWorkItems() {
      return mockLiveWorkItems;
    }
  };
}

export interface HttpClientOptions {
  baseUrl?: string;
  fetcher?: typeof fetch;
}

export function createHttpApiClient(options: HttpClientOptions = {}): CoBrainApiClient {
  const baseUrl = options.baseUrl ?? "/v1";
  const fetcher = options.fetcher ?? fetch;

  async function get<TSchema extends z.ZodTypeAny>(
    path: string,
    dataSchema: TSchema
  ): Promise<z.infer<TSchema>> {
    const response = await fetcher(`${baseUrl}${path}`, {
      method: "GET",
      headers: {
        Accept: "application/json"
      }
    });
    const body = await response.json();
    const parsed = apiResponseSchema(dataSchema).parse(body) as ApiResponse<z.infer<TSchema>>;
    if (parsed.ok === false) {
      throw new ApiClientError(parsed.error);
    }
    return parsed.data;
  }

  return {
    getWorkspaceSummary() {
      return get("/workspace", workspaceSummarySchema);
    },
    listConnections() {
      return get("/connections", z.array(connectionSummarySchema));
    },
    getSampleAnswer() {
      return get("/answers/sample", answerEnvelopeSchema);
    },
    listInsightCards() {
      return get("/insights", z.array(insightActionCardSchema));
    },
    listLedgerEntries() {
      return get("/ledger", z.array(ledgerEntrySchema));
    },
    listBrainFacts() {
      return get("/brain/facts", z.array(brainFactSchema));
    },
    listProcedureVersions() {
      return get("/brain/procedures", z.array(procedureVersionSchema));
    },
    listBrainUpdateProposals() {
      return get("/brain/update-proposals", z.array(brainUpdateProposalSchema));
    },
    listLiveWorkItems() {
      return get("/live-work", z.array(liveWorkItemSchema));
    }
  };
}
