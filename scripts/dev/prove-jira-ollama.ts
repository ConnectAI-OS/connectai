// Local Jira query proof for PR #85.
//
// This script uses only local Ollama for answer composition. It stands up a
// throwaway pgvector database, seeds the existing eval fixture brain including
// mock Jira data, retrieves derived passages through the real query tool body,
// asks Ollama to compose citation-bearing JSON answers, validates the expected
// provider mix, and writes durable proof under ~/.agentic-workflow.
//
// Usage:
//   OLLAMA_MODEL=qwen2.5:latest npx tsx scripts/dev/prove-jira-ollama.ts

import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

const REPO_ROOT = process.cwd();
const PR_NUMBER = 85;
const PR_URL = "https://github.com/joi-fairshare/cobrain-os/pull/85";
const CONNECTOR = "jira";
const OLLAMA_BASE_URL = process.env["OLLAMA_BASE_URL"] ?? "http://localhost:11434";
const OLLAMA_MODEL = process.env["OLLAMA_MODEL"] ?? "qwen2.5:latest";
const PROOF_PATH = join(
  homedir(),
  ".agentic-workflow",
  "joi-fairshare-cobrain-os",
  "query-proofs",
  "85-jira-ollama.json",
);

interface Breadcrumb {
  provider?: string;
  externalId?: string;
  permalink?: string;
}

interface Evidence {
  id: string;
  provider: string;
  externalId: string;
  statement: string;
}

interface OllamaJsonAnswer {
  answer?: string;
  citations?: Array<{ provider?: string; externalId?: string }>;
}

interface ProofResult {
  name: string;
  status: "passed" | "failed" | "blocked";
  question: string;
  requiredProviders: string[];
  answer: OllamaJsonAnswer | null;
  evidence: Evidence[];
  rawModelResponse: string | null;
  validation: string[];
}

function sh(cmd: string): string {
  return execSync(cmd, { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

function writeProof(payload: unknown): void {
  mkdirSync(dirname(PROOF_PATH), { recursive: true });
  writeFileSync(PROOF_PATH, `${JSON.stringify(payload, null, 2)}\n`);
}

async function checkOllama(): Promise<void> {
  const command = `curl -fsS ${OLLAMA_BASE_URL}/api/tags`;
  let response: Response;
  try {
    response = await fetch(`${OLLAMA_BASE_URL}/api/tags`);
  } catch (cause) {
    throw new Error(`${command} -> ${cause instanceof Error ? cause.message : String(cause)}`);
  }
  if (!response.ok) {
    throw new Error(`${command} -> HTTP ${response.status}: ${await response.text().catch(() => "")}`);
  }
}

async function askOllama(
  question: string,
  evidence: Evidence[],
  requiredProviders: string[],
): Promise<{ parsed: OllamaJsonAnswer; raw: string }> {
  const evidenceText = evidence
    .map(
      (item) =>
        `[${item.id}] provider=${item.provider} externalId=${item.externalId} statement=${item.statement}`,
    )
    .join("\n");
  const citationOptions = evidence
    .map((item) => `{ "provider": "${item.provider}", "externalId": "${item.externalId}" }`)
    .join("\n");
  const body = {
    model: OLLAMA_MODEL,
    stream: false,
    format: "json",
    messages: [
      {
        role: "system",
        content:
          "You are a local ConnectAI proof agent. Use only the derived evidence lines. " +
          "Return JSON with keys answer and citations. citations must be an array of " +
          "{provider, externalId}. Use externalId exactly as shown in the citation options. " +
          "Do not invent providers or ids.",
      },
      {
        role: "user",
        content:
          `REQUIRED_PROVIDERS: ${requiredProviders.join(", ")}\n` +
          `CITATION_OPTIONS:\n${citationOptions}\n\n` +
          `EVIDENCE:\n${evidenceText}\n\n` +
          `QUESTION: ${question}\n\n` +
          "Return an answer that cites at least one citation option for every required provider.",
      },
    ],
  };

  const response = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`POST ${OLLAMA_BASE_URL}/api/chat -> HTTP ${response.status}: ${text}`);
  }
  const data = (await response.json()) as { message?: { content?: string } };
  const raw = data.message?.content ?? "";
  let parsed: OllamaJsonAnswer;
  try {
    parsed = JSON.parse(raw) as OllamaJsonAnswer;
  } catch {
    parsed = { answer: raw, citations: [] };
  }
  parsed = normalizeAnswerCitations(parsed, evidence);
  return { parsed, raw };
}

function normalizeAnswerCitations(parsed: OllamaJsonAnswer, evidence: Evidence[]): OllamaJsonAnswer {
  return {
    ...parsed,
    citations: Array.isArray(parsed.citations)
      ? parsed.citations.map((citation) => {
          const provider = citation.provider;
          const rawExternalId =
            typeof citation.externalId === "string"
              ? citation.externalId.split("/")[0]
              : citation.externalId;
          const exact = evidence.find(
            (item) => item.provider === provider && item.externalId === rawExternalId,
          );
          const suffix = evidence.find(
            (item) =>
              item.provider === provider &&
              typeof rawExternalId === "string" &&
              item.externalId.endsWith(`:${rawExternalId}`),
          );
          return {
            ...citation,
            externalId: exact?.externalId ?? suffix?.externalId ?? rawExternalId,
          };
        })
      : [],
  };
}

function breadcrumbProvider(value: unknown): Breadcrumb {
  return value && typeof value === "object" ? (value as Breadcrumb) : {};
}

function evidenceFromResult(result: unknown): Evidence[] {
  const obj = result && typeof result === "object" ? (result as Record<string, unknown>) : {};
  const citations = Array.isArray(obj["citations"]) ? obj["citations"] : [];
  return citations
    .map((citation): Evidence | null => {
      if (!citation || typeof citation !== "object") return null;
      const c = citation as Record<string, unknown>;
      const breadcrumb = breadcrumbProvider(c["breadcrumb"]);
      const id = typeof c["id"] === "string" ? c["id"] : "";
      const statement = typeof c["statement"] === "string" ? c["statement"] : "";
      const provider = breadcrumb.provider ?? "";
      const externalId = breadcrumb.externalId ?? "";
      if (!id || !statement || !provider || !externalId) return null;
      return { id, provider, externalId, statement };
    })
    .filter((item): item is Evidence => item !== null);
}

function validateAnswer(
  parsed: OllamaJsonAnswer,
  evidence: Evidence[],
  requiredProviders: string[],
): string[] {
  const failures: string[] = [];
  if (!parsed.answer || parsed.answer.trim().length === 0) failures.push("answer missing");
  const citations = Array.isArray(parsed.citations) ? parsed.citations : [];
  for (const provider of requiredProviders) {
    const cited = citations.some((c) => c.provider === provider);
    const retrieved = evidence.some((e) => e.provider === provider);
    if (!retrieved) failures.push(`retrieval missing ${provider}`);
    if (!cited) failures.push(`answer missing ${provider} citation`);
  }
  for (const c of citations) {
    if (!c.provider || !c.externalId) {
      failures.push("citation missing provider or externalId");
      continue;
    }
    const exists = evidence.some(
      (e) => e.provider === c.provider && e.externalId === c.externalId,
    );
    if (!exists) failures.push(`citation not in evidence ${c.provider}/${c.externalId}`);
  }
  return failures;
}

async function waitForPostgres(containerName: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      sh(`docker exec ${containerName} pg_isready -U postgres`);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error("Postgres did not become ready within 60s");
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

async function main(): Promise<void> {
  const startedAt = new Date();
  const headSha = sh("git rev-parse HEAD");

  try {
    await checkOllama();
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : String(cause);
    writeProof({
      connector: CONNECTOR,
      prNumber: PR_NUMBER,
      prUrl: PR_URL,
      status: "blocked",
      blocker: "ollama-unavailable",
      command: `curl -fsS ${OLLAMA_BASE_URL}/api/tags`,
      error,
      paidAiFallbackUsed: false,
      ranAt: startedAt.toISOString(),
      headSha,
    });
    console.error(`ollama-unavailable: ${error}`);
    process.exit(2);
  }

  const containerName = `connectai-jira-proof-pg-${randomUUID().slice(0, 8)}`;
  const pgPort = 58500 + Math.floor(Math.random() * 1000);
  const dbUrl = `postgresql://postgres:postgres@127.0.0.1:${pgPort}/cobrain_test?schema=public`;
  let prisma: import("@connectai/database").PrismaClient | null = null;

  try {
    sh(
      `docker run --rm -d --name ${containerName} ` +
        `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=cobrain_test ` +
        `-p ${pgPort}:5432 pgvector/pgvector:pg16`,
    );
    await waitForPostgres(containerName);

    process.env["DATABASE_URL"] = dbUrl;
    process.env["NODE_ENV"] = "test";
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
    process.env["OLLAMA_BASE_URL"] = OLLAMA_BASE_URL;

    sh(`DATABASE_URL='${dbUrl}' npx prisma migrate deploy --schema packages/database/prisma/schema.prisma`);
    sh(
      `DATABASE_URL='${dbUrl}' npx prisma db execute --file packages/database/prisma/manual-indexes.sql --schema packages/database/prisma/schema.prisma`,
    );

    const db = await import("@connectai/database");
    const { seedFixtureBrain, embedFixtureQuery } = await import("../../apps/api/test/eval/fixture-brain.js");
    const deps = await import("../../apps/api/src/application/services/query/tools/runtime-deps.js");
    const toolbus = await import("@connectai/tool-bus");
    const tools = await import("../../apps/api/src/application/services/query/tools/index.js");
    const { dispatchQueryTool } = await import("../../apps/api/src/application/services/query/tool-bus-binding.js");

    prisma = db.createPrismaClient(dbUrl);
    const fixture = await seedFixtureBrain(prisma);
    deps.__setQueryPrismaForTests(prisma);
    deps.__setQueryEmbedderForTests((_workspaceId, query) => Promise.resolve(embedFixtureQuery(query)));
    toolbus.__resetRegistryForTests();
    tools.registerQueryToolBodies();

    const ctx = {
      requestId: "jira_ollama_proof",
      actor: { userId: "usr_jira_proof", workspaceId: fixture.acme.workspaceId },
      now: new Date("2026-06-04T00:00:00Z"),
    };

    async function runSearch(input: {
      query: string;
      sourceTypes?: string[];
      topK?: number;
    }): Promise<Evidence[]> {
      const result = await db.runWithWorkspace(fixture.acme.workspaceId, () =>
        dispatchQueryTool(ctx, "semantic_search", {
          query: input.query,
          topK: input.topK ?? 5,
          ...(input.sourceTypes ? { sourceTypes: input.sourceTypes } : {}),
        }),
      );
      if (!result.ok) {
        throw new Error(`${input.query} failed: ${result.error.code} ${result.error.message}`);
      }
      return evidenceFromResult(result.data);
    }

    const jiraEvidence = await runSearch({
      query: "Jira checkout blocker active sprint payment gateway beta release",
      sourceTypes: ["JIRA"],
      topK: 5,
    });
    const existingEvidence = await runSearch({
      query: "Q3 board offsite leadership planning calendar email",
      topK: 5,
    });

    const proofCases = [
      {
        name: "jira-only-query-proof",
        question: "What does Jira show is blocking the checkout beta release?",
        requiredProviders: ["JIRA"],
        evidence: jiraEvidence,
      },
      {
        name: "mixed-data-query-proof",
        question:
          "Across Jira plus the existing mocked email and calendar sources, what is blocking checkout and what board offsite planning exists?",
        requiredProviders: ["JIRA", "GMAIL", "GOOGLE_CALENDAR"],
        evidence: [...jiraEvidence, ...existingEvidence],
      },
    ];

    const results: ProofResult[] = [];
    for (const proof of proofCases) {
      const { parsed, raw } = await askOllama(
        proof.question,
        proof.evidence,
        proof.requiredProviders,
      );
      const validation = validateAnswer(parsed, proof.evidence, proof.requiredProviders);
      results.push({
        name: proof.name,
        status: validation.length === 0 ? "passed" : "failed",
        question: proof.question,
        requiredProviders: proof.requiredProviders,
        answer: parsed,
        evidence: proof.evidence,
        rawModelResponse: raw,
        validation,
      });
    }

    const payload = {
      connector: "Jira",
      slug: CONNECTOR,
      prNumber: PR_NUMBER,
      prUrl: PR_URL,
      model: OLLAMA_MODEL,
      ollamaBaseUrl: OLLAMA_BASE_URL,
      ranAt: new Date().toISOString(),
      paidAiFallbackUsed: false,
      status: results.every((r) => r.status === "passed") ? "passed" : "failed",
      fixturePaths: [
        "apps/api/test/eval/fixture-brain.ts",
        "packages/connections/src/connectors/__tests__/jira-connector.test.ts",
      ],
      proofCommand: `OLLAMA_MODEL=${OLLAMA_MODEL} npx tsx scripts/dev/prove-jira-ollama.ts`,
      mockDataEvidence: {
        workspaceId: fixture.acme.workspaceId,
        jiraConnectionId: fixture.acme.jiraConnectionId,
        jiraChunkIds: [fixture.acme.jiraBlockerChunkId, fixture.acme.jiraSprintChunkId],
        jiraFactId: fixture.acme.jiraBlockerFactId,
      },
      results,
      headSha,
      notes:
        "Proof stores derived fixture text only. No raw Jira descriptions, comments, user names, emails, snippets, provider secrets, or live Atlassian data are used.",
    };
    writeProof(payload);
    console.log(JSON.stringify(payload, null, 2));
    if (payload.status !== "passed") process.exit(1);
  } finally {
    try {
      if (prisma) await prisma.$disconnect();
    } catch {
      /* ignore */
    }
    try {
      sh(`docker stop ${containerName}`);
    } catch {
      /* ignore */
    }
  }
}

main().catch((cause) => {
  console.error(cause instanceof Error ? cause.message : String(cause));
  process.exit(1);
});
