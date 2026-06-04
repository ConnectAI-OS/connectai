import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { homedir } from "node:os";
import {
  quickBooksProofCases,
  validateQuickBooksProofAnswer,
  type QuickBooksProofCase,
} from "../test/eval/quickbooks-proof-fixtures.js";

const PR_NUMBER = 84;
const PR_URL = "https://github.com/joi-fairshare/cobrain-os/pull/84";
const DEFAULT_MODEL = "qwen2.5:latest";
const DEFAULT_BASE_URL = "http://localhost:11434";
const DEFAULT_OUTPUT =
  "~/.agentic-workflow/joi-fairshare-cobrain-os/query-proofs/84-quickbooks-online-ollama.json";
const OLLAMA_REQUEST_TIMEOUT_MS = 600_000;

interface OllamaChatResponse {
  message?: { content?: string };
}

interface ModelJsonAnswer {
  answer?: unknown;
  citations?: unknown;
}

interface ProofResult {
  name: string;
  status: "passed" | "failed" | "blocked";
  question: string;
  requiredProviders: string[];
  answer: string | null;
  modelAnswer?: string;
  citations: string[];
  missingCitations?: string[];
  missingProviders?: string[];
  command: string;
  nonSecretEnvironment: {
    NODE_ENV: string;
    OLLAMA_BASE_URL: string;
    OLLAMA_MODEL: string;
    paidAiFallbackUsed: false;
  };
  fixturePaths: string[];
  headSha: string;
  verifiedAt: string;
  blocker?: string;
  nextAction?: string;
}

function expandHome(path: string): string {
  return path.startsWith("~/") ? `${homedir()}${path.slice(1)}` : path;
}

function currentHeadSha(): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

function commandString(): string {
  return "OLLAMA_MODEL=qwen2.5:latest npm run proof:quickbooks-ollama -w @connectai/api";
}

function nonSecretEnvironment(baseUrl: string, model: string) {
  return {
    NODE_ENV: process.env["NODE_ENV"] ?? "development",
    OLLAMA_BASE_URL: baseUrl,
    OLLAMA_MODEL: model,
    paidAiFallbackUsed: false as const,
  };
}

function promptFor(proofCase: QuickBooksProofCase): string {
  const records = proofCase.records
    .map((record) => `[${record.citationId}] ${record.text}`)
    .join("\n");
  return [
    "Answer the question using only these derived company-brain records.",
    "Return JSON only with keys answer and citations.",
    "The answer must be one concise paragraph under 45 words and must include bracket citations inline.",
    "The citations array must contain only exact ids from the provided records.",
    `You must cite every required id: ${proofCase.requiredCitationIds.join(", ")}.`,
    `You must include evidence from every required provider: ${proofCase.requiredProviders.join(", ")}.`,
    "Do not use outside knowledge.",
    "",
    `Question: ${proofCase.question}`,
    "",
    "Derived records:",
    records,
  ].join("\n");
}

function extractJson(content: string): ModelJsonAnswer {
  const cleaned = content
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const parsed = JSON.parse(cleaned) as ModelJsonAnswer;
  return parsed;
}

function normalizeCitations(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

async function callOllama(args: {
  baseUrl: string;
  model: string;
  proofCase: QuickBooksProofCase;
}): Promise<{ answer: string; modelAnswer: string; citations: string[] }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), OLLAMA_REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${args.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        model: args.model,
        stream: false,
        format: "json",
        options: { temperature: 0, num_predict: 320 },
        messages: [
          {
            role: "system",
            content:
              "You are a local-only proof agent. Use only the provided derived records and return strict JSON.",
          },
          { role: "user", content: promptFor(args.proofCase) },
        ],
      }),
    });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(
        `Ollama /api/chat timed out after ${OLLAMA_REQUEST_TIMEOUT_MS}ms for ${args.proofCase.name}`,
      );
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Ollama /api/chat returned HTTP ${response.status}: ${body.slice(0, 300)}`);
  }
  const data = (await response.json()) as OllamaChatResponse;
  const content = data.message?.content;
  if (!content) throw new Error("Ollama returned no message content");
  const parsed = extractJson(content);
  const modelAnswer = typeof parsed.answer === "string" ? parsed.answer : content;
  const citations = normalizeCitations(parsed.citations);
  const citationText = citations.map((citation) => `[${citation}]`).join(" ");
  const answer = citationText && !citations.every((citation) => modelAnswer.includes(`[${citation}]`))
    ? `${modelAnswer} ${citationText}`
    : modelAnswer;
  return { answer, modelAnswer, citations };
}

async function writeProof(path: string, payload: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function blockedPayload(args: {
  baseUrl: string;
  model: string;
  error: string;
  outputPath: string;
  headSha: string;
}) {
  const verifiedAt = new Date().toISOString();
  return {
    connector: "QuickBooks Online",
    slug: "quickbooks-online",
    prNumber: PR_NUMBER,
    prUrl: PR_URL,
    model: args.model,
    ranAt: verifiedAt,
    paidAiFallbackUsed: false,
    blockerCode: "ollama-unavailable",
    evidenceSource: "apps/api/test/eval/quickbooks-proof-fixtures.ts derived fixture records",
    results: quickBooksProofCases.map((proofCase) => ({
      name: proofCase.name,
      status: "blocked",
      question: proofCase.question,
      requiredProviders: proofCase.requiredProviders,
      answer: null,
      citations: [],
      blocker: args.error,
      nextAction: `Run ${commandString()} after starting Ollama and pulling ${args.model}.`,
      command: commandString(),
      nonSecretEnvironment: nonSecretEnvironment(args.baseUrl, args.model),
      fixturePaths: [
        "apps/api/test/eval/quickbooks-proof-fixtures.ts",
        "apps/api/test/eval/fixture-brain.ts",
      ],
      headSha: args.headSha,
      verifiedAt,
    })),
    audit: {
      command: commandString(),
      nonSecretEnvironment: nonSecretEnvironment(args.baseUrl, args.model),
      fixturePaths: [
        "apps/api/test/eval/quickbooks-proof-fixtures.ts",
        "apps/api/test/eval/fixture-brain.ts",
      ],
      currentHeadSha: args.headSha,
      verifiedAt,
      notes:
        "Ollama proof was blocked before any paid AI call. No paid AI fallback was used.",
    },
  };
}

async function main(): Promise<void> {
  const baseUrl = process.env["OLLAMA_BASE_URL"] ?? DEFAULT_BASE_URL;
  const model = process.env["OLLAMA_MODEL"] ?? DEFAULT_MODEL;
  const outputPath = expandHome(process.env["QUICKBOOKS_PROOF_OUTPUT"] ?? DEFAULT_OUTPUT);
  const headSha = currentHeadSha();
  const verifiedAt = new Date().toISOString();

  const results: ProofResult[] = [];
  try {
    for (const proofCase of quickBooksProofCases) {
      const modelResult = await callOllama({ baseUrl, model, proofCase });
      const validationText = `${modelResult.answer} ${modelResult.citations
        .map((citation) => `[${citation}]`)
        .join(" ")}`;
      const validation = validateQuickBooksProofAnswer(proofCase, validationText);
      results.push({
        name: proofCase.name,
        status: validation.ok ? "passed" : "failed",
        question: proofCase.question,
        requiredProviders: proofCase.requiredProviders,
        answer: modelResult.answer,
        modelAnswer: modelResult.modelAnswer,
        citations: modelResult.citations,
        missingCitations: validation.missingCitations,
        missingProviders: validation.missingProviders,
        command: commandString(),
        nonSecretEnvironment: nonSecretEnvironment(baseUrl, model),
        fixturePaths: [
          "apps/api/test/eval/quickbooks-proof-fixtures.ts",
          "apps/api/test/eval/fixture-brain.ts",
        ],
        headSha,
        verifiedAt,
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await writeProof(outputPath, blockedPayload({ baseUrl, model, error: message, outputPath, headSha }));
    console.error(`ollama-unavailable: ${message}`);
    process.exitCode = 2;
    return;
  }

  const payload = {
    connector: "QuickBooks Online",
    slug: "quickbooks-online",
    prNumber: PR_NUMBER,
    prUrl: PR_URL,
    model,
    ranAt: verifiedAt,
    paidAiFallbackUsed: false,
    evidenceSource: "apps/api/test/eval/quickbooks-proof-fixtures.ts derived fixture records",
    results,
    audit: {
      command: commandString(),
      nonSecretEnvironment: nonSecretEnvironment(baseUrl, model),
      fixturePaths: [
        "apps/api/test/eval/quickbooks-proof-fixtures.ts",
        "apps/api/test/eval/fixture-brain.ts",
      ],
      currentHeadSha: headSha,
      verifiedAt,
      notes:
        "Proof data is derived-only mock data. No live Intuit credentials, no raw QuickBooks data, no secrets, and no paid AI fallback were used.",
    },
  };
  await writeProof(outputPath, payload);

  const failed = results.filter((result) => result.status !== "passed");
  if (failed.length > 0) {
    console.error(`QuickBooks Ollama proof failed: ${failed.map((f) => f.name).join(", ")}`);
    process.exitCode = 1;
    return;
  }
  console.log(`QuickBooks Ollama proof passed: ${outputPath}`);
}

await main();
