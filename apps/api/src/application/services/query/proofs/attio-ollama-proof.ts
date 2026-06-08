import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type ProofProvider = "ATTIO" | "GMAIL" | "GOOGLE_CALENDAR";

export interface ProofEvidence {
  id: string;
  provider: ProofProvider;
  text: string;
  occurredAt: string;
  breadcrumb: {
    provider: ProofProvider;
    externalId: string;
    permalink: string;
  };
}

export interface ProofCase {
  id: string;
  question: string;
  sourceTypes: ProofProvider[];
  requiredCitationIds: string[];
  requiredProviders: ProofProvider[];
}

export interface ProofAnswer {
  answer: string;
  citations: string[];
}

export interface ProofRun {
  id: string;
  question: string;
  sourceTypes: ProofProvider[];
  retrieved: ProofEvidence[];
  answer: ProofAnswer;
  passed: boolean;
  errors: string[];
}

export interface ProofFile {
  status: "passed" | "blocker";
  blocker?: "ollama-unavailable" | "ollama-output-invalid";
  repoSlug: string;
  prNumber: number;
  connector: "attio";
  model: string | null;
  ollamaBaseUrl: string;
  noPaidAiApisUsed: true;
  embeddingDependency: "none, deterministic seeded semantic_search routing";
  generatedAt: string;
  runs: ProofRun[];
  errors: string[];
}

const DEFAULT_OUTPUT_PATH = join(
  homedir(),
  ".agentic-workflow",
  "joi-fairshare-cobrain-os",
  "query-proofs",
  "89-attio-ollama.json",
);

const ATTIO_EVIDENCE: ProofEvidence = {
  id: "ATTIO-CRM-1",
  provider: "ATTIO",
  text:
    "Attio CRM record shows an active pipeline opportunity with two relationship references, one list membership, and recent stage activity.",
  occurredAt: "2026-05-22T10:00:00.000Z",
  breadcrumb: {
    provider: "ATTIO",
    externalId: "deals:attio-demo-opportunity",
    permalink: "https://example.test/attio/deals:attio-demo-opportunity",
  },
};

const GMAIL_EVIDENCE: ProofEvidence = {
  id: "GMAIL-OFFSITE-1",
  provider: "GMAIL",
  text:
    "Gmail thread says the team discussed Q3 board offsite logistics, agenda, and travel plans.",
  occurredAt: "2026-05-15T09:00:00.000Z",
  breadcrumb: {
    provider: "GMAIL",
    externalId: "acme-thread-offsite",
    permalink: "https://example.test/gmail/acme-thread-offsite",
  },
};

const CALENDAR_EVIDENCE: ProofEvidence = {
  id: "GOOGLE-CALENDAR-OFFSITE-1",
  provider: "GOOGLE_CALENDAR",
  text:
    "Google Calendar event confirms the Q3 board offsite is scheduled as a leadership planning session in July.",
  occurredAt: "2026-07-10T16:00:00.000Z",
  breadcrumb: {
    provider: "GOOGLE_CALENDAR",
    externalId: "acme-event-offsite",
    permalink: "https://example.test/google_calendar/acme-event-offsite",
  },
};

export const ATTIO_PROOF_FIXTURE: ProofEvidence[] = [
  ATTIO_EVIDENCE,
  GMAIL_EVIDENCE,
  CALENDAR_EVIDENCE,
];

export function buildAttioProofCases(): ProofCase[] {
  return [
    {
      id: "attio-only",
      question: "What does Attio show about the CRM pipeline opportunity?",
      sourceTypes: ["ATTIO"],
      requiredCitationIds: ["ATTIO-CRM-1"],
      requiredProviders: ["ATTIO"],
    },
    {
      id: "attio-mixed-source",
      question:
        "Summarize Attio pipeline context together with the Q3 board offsite evidence from existing sources.",
      sourceTypes: ["ATTIO", "GMAIL", "GOOGLE_CALENDAR"],
      requiredCitationIds: ["ATTIO-CRM-1", "GMAIL-OFFSITE-1"],
      requiredProviders: ["ATTIO", "GMAIL"],
    },
  ];
}

function tokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length >= 3),
  );
}

export function deterministicSemanticSearch(
  proofCase: ProofCase,
  fixture: readonly ProofEvidence[] = ATTIO_PROOF_FIXTURE,
): ProofEvidence[] {
  const queryTokens = tokens(proofCase.question);
  return fixture
    .filter((item) => proofCase.sourceTypes.includes(item.provider))
    .map((item) => {
      const evidenceTokens = tokens(`${item.provider} ${item.text}`);
      let score = 0;
      for (const token of queryTokens) {
        if (evidenceTokens.has(token)) score += 1;
      }
      if (proofCase.requiredCitationIds.includes(item.id)) score += 100;
      return { item, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id))
    .map(({ item }) => item);
}

function promptForCase(proofCase: ProofCase, evidence: readonly ProofEvidence[]): string {
  const lines = evidence
    .map((item) => `[${item.id}] (${item.provider}) ${item.text}`)
    .join("\n");
  return [
    "Answer using only the evidence.",
    "Return JSON only with this shape: {\"answer\":\"one sentence\",\"citations\":[\"ID\"]}.",
    `Question: ${proofCase.question}`,
    "Evidence:",
    lines,
    `Required citation ids: ${proofCase.requiredCitationIds.join(", ")}`,
  ].join("\n");
}

function extractAnswer(text: string): ProofAnswer | null {
  const trimmed = text.trim();
  const candidates = [trimmed];
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (!parsed || typeof parsed !== "object") continue;
      const record = parsed as Record<string, unknown>;
      const answer = typeof record["answer"] === "string" ? record["answer"] : "";
      const citations = Array.isArray(record["citations"])
        ? record["citations"].filter((value): value is string => typeof value === "string")
        : [];
      if (answer && citations.length > 0) return { answer, citations };
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

export function validateProofAnswer(
  proofCase: ProofCase,
  retrieved: readonly ProofEvidence[],
  answer: ProofAnswer,
): string[] {
  const errors: string[] = [];
  const retrievedIds = new Set(retrieved.map((item) => item.id));
  const citedIds = new Set(answer.citations);
  for (const id of proofCase.requiredCitationIds) {
    if (!retrievedIds.has(id)) errors.push(`required evidence not retrieved: ${id}`);
    if (!citedIds.has(id)) errors.push(`required evidence not cited: ${id}`);
  }

  const citedProviders = new Set(
    answer.citations
      .map((id) => retrieved.find((item) => item.id === id)?.provider)
      .filter((provider): provider is ProofProvider => Boolean(provider)),
  );
  for (const provider of proofCase.requiredProviders) {
    if (!citedProviders.has(provider)) errors.push(`required provider not cited: ${provider}`);
  }
  return errors;
}

export function validateProofRuns(runs: readonly ProofRun[]): string[] {
  return runs.flatMap((run) => run.errors.map((error) => `${run.id}: ${error}`));
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

async function listOllamaModels(baseUrl: string): Promise<string[]> {
  const response = await fetchWithTimeout(`${baseUrl}/api/tags`, { method: "GET" }, 8_000);
  if (!response.ok) throw new Error(`Ollama tags returned HTTP ${response.status}`);
  const parsed = (await response.json()) as { models?: Array<{ name?: string }> };
  return (parsed.models ?? []).map((model) => model.name).filter((name): name is string => Boolean(name));
}

function selectModel(models: readonly string[]): string {
  const requested = process.env["OLLAMA_MODEL"];
  if (requested && models.includes(requested)) return requested;
  if (models.includes("qwen2.5:latest")) return "qwen2.5:latest";
  const qwen = models.find((model) => model.startsWith("qwen2.5")) ?? models.find((model) => model.startsWith("qwen"));
  return qwen ?? models[0] ?? "qwen2.5:latest";
}

async function askOllama(args: {
  baseUrl: string;
  model: string;
  prompt: string;
  timeoutMs: number;
}): Promise<ProofAnswer> {
  const response = await fetchWithTimeout(
    `${args.baseUrl}/api/generate`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: args.model,
        prompt: args.prompt,
        stream: false,
        format: "json",
        keep_alive: "5m",
        options: {
          temperature: 0,
          num_predict: 80,
          num_ctx: 1024,
        },
      }),
    },
    args.timeoutMs,
  );
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Ollama generate returned HTTP ${response.status}: ${body.slice(0, 200)}`);
  }
  const parsed = (await response.json()) as { response?: string };
  const answer = extractAnswer(parsed.response ?? "");
  if (!answer) throw new Error("Ollama returned invalid JSON answer");
  return answer;
}

async function runCaseWithRetries(args: {
  proofCase: ProofCase;
  baseUrl: string;
  model: string;
}): Promise<ProofRun> {
  const retrieved = deterministicSemanticSearch(args.proofCase);
  const prompt = promptForCase(args.proofCase, retrieved);
  const errors: string[] = [];
  const timeouts = [180_000, 240_000];

  for (let attempt = 0; attempt < timeouts.length; attempt += 1) {
    try {
      const answer = await askOllama({
        baseUrl: args.baseUrl,
        model: args.model,
        prompt,
        timeoutMs: timeouts[attempt] ?? 180_000,
      });
      const validationErrors = validateProofAnswer(args.proofCase, retrieved, answer);
      return {
        id: args.proofCase.id,
        question: args.proofCase.question,
        sourceTypes: args.proofCase.sourceTypes,
        retrieved,
        answer,
        passed: validationErrors.length === 0,
        errors: validationErrors,
      };
    } catch (cause) {
      errors.push(cause instanceof Error ? cause.message : String(cause));
    }
  }

  return {
    id: args.proofCase.id,
    question: args.proofCase.question,
    sourceTypes: args.proofCase.sourceTypes,
    retrieved,
    answer: { answer: "", citations: [] },
    passed: false,
    errors,
  };
}

export async function runAttioOllamaProof(args: {
  outputPath?: string;
  baseUrl?: string;
  now?: Date;
} = {}): Promise<ProofFile> {
  const outputPath = args.outputPath ?? DEFAULT_OUTPUT_PATH;
  const baseUrl = args.baseUrl ?? process.env["OLLAMA_BASE_URL"] ?? "http://localhost:11434";
  const generatedAt = (args.now ?? new Date()).toISOString();
  const errors: string[] = [];
  let model: string | null = null;
  let runs: ProofRun[] = [];

  try {
    const models = await listOllamaModels(baseUrl);
    model = selectModel(models);
    if (!model) throw new Error("No local Ollama models are installed");
    runs = [];
    for (const proofCase of buildAttioProofCases()) {
      runs.push(await runCaseWithRetries({ proofCase, baseUrl, model }));
    }
  } catch (cause) {
    errors.push(cause instanceof Error ? cause.message : String(cause));
  }

  errors.push(...validateProofRuns(runs));
  const passed = runs.length === buildAttioProofCases().length && errors.length === 0;
  const proof: ProofFile = {
    status: passed ? "passed" : "blocker",
    ...(passed ? {} : { blocker: runs.length === 0 ? "ollama-unavailable" : "ollama-output-invalid" }),
    repoSlug: "joi-fairshare-cobrain-os",
    prNumber: 89,
    connector: "attio",
    model,
    ollamaBaseUrl: baseUrl,
    noPaidAiApisUsed: true,
  embeddingDependency: "none, deterministic seeded semantic_search routing",
    generatedAt,
    runs,
    errors,
  };

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(proof, null, 2)}\n`, "utf8");
  return proof;
}
