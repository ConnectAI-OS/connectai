import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const command =
  "npm run proof:zoom -w @connectai/api -- --out ~/.agentic-workflow/joi-fairshare-cobrain-os/query-proofs/86-zoom-ollama.json";

type ProofResult = {
  name: string;
  status: "passed" | "failed" | "blocked";
  question: string;
  requiredProviders: string[];
  answer: string | null;
  citations: Array<{ provider: string; statement: string; breadcrumb: unknown }>;
  blocker?: string;
  nextAction?: string;
};

function argValue(name: string): string | null {
  const idx = process.argv.indexOf(name);
  if (idx === -1) return null;
  return process.argv[idx + 1] ?? null;
}

function sh(cmd: string, args: string[], env: NodeJS.ProcessEnv = process.env): string {
  return execFileSync(cmd, args, {
    cwd: repoRoot,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  }).toString().trim();
}

async function ollamaAvailable(): Promise<{ ok: true } | { ok: false; error: string }> {
  const base = process.env["OLLAMA_BASE_URL"] ?? "http://localhost:11434";
  const model = process.env["OLLAMA_MODEL"] ?? "qwen2.5:latest";
  try {
    const response = await fetch(`${base}/api/tags`);
    if (!response.ok) return { ok: false, error: `GET /api/tags returned ${response.status}` };
    const body = (await response.json()) as { models?: Array<{ name?: string; model?: string }> };
    const names = new Set((body.models ?? []).flatMap((m) => [m.name, m.model]).filter(Boolean));
    if (!names.has(model)) {
      return { ok: false, error: `Ollama model ${model} is not pulled locally` };
    }
    return { ok: true };
  } catch (cause) {
    return {
      ok: false,
      error: cause instanceof Error ? cause.message : String(cause),
    };
  }
}

async function writeJson(path: string | null, data: unknown): Promise<void> {
  const text = JSON.stringify(data, null, 2) + "\n";
  if (!path) {
    console.log(text);
    return;
  }
  const expanded = path.startsWith("~/")
    ? resolve(process.env["HOME"] ?? "", path.slice(2))
    : path;
  await mkdir(dirname(expanded), { recursive: true });
  await writeFile(expanded, text, "utf8");
  console.log(expanded);
}

function providerOf(citation: { breadcrumb: unknown }): string {
  const breadcrumb = citation.breadcrumb;
  if (breadcrumb && typeof breadcrumb === "object") {
    const provider = (breadcrumb as Record<string, unknown>)["provider"];
    if (typeof provider === "string") return provider;
  }
  return "UNKNOWN";
}

function assertProviders(result: ProofResult, providers: readonly string[]): void {
  const got = new Set(result.citations.map((c) => c.provider));
  for (const provider of providers) {
    if (!got.has(provider)) {
      throw new Error(`${result.name} missing provider ${provider}; got ${Array.from(got).join(",")}`);
    }
  }
}

function assertContains(result: ProofResult, pattern: RegExp): void {
  const haystack = [result.answer ?? "", ...result.citations.map((c) => c.statement)].join("\n");
  if (!pattern.test(haystack)) {
    throw new Error(`${result.name} missing expected derived evidence ${String(pattern)}`);
  }
}

async function main(): Promise<void> {
  const outPath = argValue("--out");
  process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
  process.env["OLLAMA_MODEL"] = process.env["OLLAMA_MODEL"] ?? "qwen2.5:latest";
  process.env["NODE_ENV"] = "test";
  process.env["OLLAMA_THINK"] = "0";

  const ollama = await ollamaAvailable();
  if (!ollama.ok) {
    const blocked = {
      connector: "Zoom",
      slug: "zoom",
      prNumber: 86,
      prUrl: "https://github.com/joi-fairshare/cobrain-os/pull/86",
      model: process.env["OLLAMA_MODEL"],
      ranAt: new Date().toISOString(),
      paidAiFallbackUsed: false,
      blocker: "ollama-unavailable",
      command,
      error: ollama.error,
      results: [],
    };
    await writeJson(outPath, blocked);
    process.exitCode = 2;
    return;
  }

  const containerName = `connectai-zoom-proof-pg-${randomUUID().slice(0, 8)}`;
  const pgPort = 58100 + Math.floor(Math.random() * 1500);
  const dbUrl = `postgresql://postgres:postgres@127.0.0.1:${pgPort}/cobrain_zoom_proof?schema=public`;
  const env = { ...process.env, DATABASE_URL: dbUrl, NODE_ENV: "test" };
  process.env["DATABASE_URL"] = dbUrl;

  let dockerStarted = false;
  try {
    sh("docker", [
      "run",
      "--rm",
      "-d",
      "--name",
      containerName,
      "-e",
      "POSTGRES_PASSWORD=postgres",
      "-e",
      "POSTGRES_DB=cobrain_zoom_proof",
      "-p",
      `${pgPort}:5432`,
      "pgvector/pgvector:pg16",
    ], env);
    dockerStarted = true;

    const deadline = Date.now() + 60_000;
    for (;;) {
      try {
        sh("docker", ["exec", containerName, "pg_isready", "-U", "postgres"], env);
        break;
      } catch {
        if (Date.now() > deadline) throw new Error("Postgres did not become ready within 60s");
        await new Promise((resolveWait) => setTimeout(resolveWait, 1000));
      }
    }

    sh("npx", [
      "prisma",
      "migrate",
      "deploy",
      "--schema",
      "packages/database/prisma/schema.prisma",
    ], env);
    sh("npx", [
      "prisma",
      "db",
      "execute",
      "--file",
      "packages/database/prisma/manual-indexes.sql",
      "--schema",
      "packages/database/prisma/schema.prisma",
    ], env);

    const db = await import("@connectai/database");
    const { __resetRegistryForTests } = await import("@connectai/tool-bus");
    const deps = await import("../src/application/services/query/tools/runtime-deps.js");
    const tools = await import("../src/application/services/query/tools/index.js");
    const { routeAndAnswer } = await import("../src/application/services/query/router.js");
    const { dispatchLLMCall } = await import("@connectai/inference");
    const {
      ZOOM_PROOF_QUESTIONS,
      embedZoomProofQuery,
      seedZoomProofBrain,
    } = await import("../test/fixtures/zoom-proof-brain.js");

    const client = db.createPrismaClient(dbUrl);
    deps.__setQueryPrismaForTests(client);
    deps.__setQueryEmbedderForTests((_workspaceId, query) =>
      Promise.resolve(embedZoomProofQuery(query)),
    );
    __resetRegistryForTests();
    tools.registerQueryToolBodies();

    const fixture = await seedZoomProofBrain(client);
    const ctx = {
      requestId: "zoom_proof",
      actor: { userId: "usr_zoom_proof", workspaceId: fixture.acme.workspaceId },
      now: new Date("2026-06-04T00:00:00Z"),
    };

    async function ask(
      name: string,
      question: string,
      sourceTypes?: string[],
    ): Promise<ProofResult> {
      const result = await db.runWithWorkspace(ctx.actor.workspaceId, () =>
        routeAndAnswer(ctx, question, {
          deps: {
            dispatchLLM: async (input) => {
              if (input.system.includes("query ROUTER")) {
                // The loop decider re-routes each step; STOP with {"intent":"answer"} once evidence is
                // gathered so the seeded semantic_search dispatches once before the terminal compose.
                if (input.messages.map((m) => m.content).join("\n").includes("<<<BEGIN EVIDENCE")) {
                  return { ok: true, data: { finalText: JSON.stringify({ intent: "answer" }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
                }
                return {
                  ok: true,
                  data: {
                    finalText: JSON.stringify({
                      intent: "trivial",
                      steps: [
                        {
                          tool: "semantic_search",
                          args: {
                            query: question,
                            topK: 8,
                            ...(sourceTypes ? { sourceTypes } : {}),
                          },
                        },
                      ],
                    }),
                    finishReason: "end_turn",
                    contractOk: true,
                    contractRetries: 0,
                  },
                };
              }
              return dispatchLLMCall(input);
            },
          },
          // CON-45: the router always runs the bounded agent loop. This proof deterministically routes
          // EVERY question to semantic_search via the injected dispatchLLM (it gates on the "query ROUTER"
          // system prompt the loop decider carries, returns the seeded plan, then answers once evidence
          // is gathered), so the deterministic zoom-retrieval path is proven without a real model call.
        }),
      );
      if (!result.ok) {
        return {
          name,
          status: "failed",
          question,
          requiredProviders: [],
          answer: null,
          citations: [],
          blocker: result.error.code,
          nextAction: result.error.message,
        };
      }
      const data = result.data;
      const citations = data.citations.map((citation) => ({
        provider: providerOf(citation),
        statement: citation.statement,
        breadcrumb: citation.breadcrumb,
      }));
      return {
        name,
        status: data.declined ? "failed" : "passed",
        question,
        requiredProviders: [],
        answer: data.answer,
        citations,
        ...(data.declined ? { blocker: data.reason, nextAction: data.answer } : {}),
      };
    }

    const zoomOnly = await ask("zoom-mock-transcript-query", ZOOM_PROOF_QUESTIONS.zoomOnly, [
      "ZOOM",
    ]);
    zoomOnly.requiredProviders = ["ZOOM"];
    const mixed = await ask("zoom-plus-existing-mock-query", ZOOM_PROOF_QUESTIONS.mixed);
    mixed.requiredProviders = ["ZOOM", "GMAIL_OR_GOOGLE_CALENDAR"];

    assertProviders(zoomOnly, ["ZOOM"]);
    assertContains(zoomOnly, /pilot discount|pricing recap|follow-up|follow up/i);

    assertProviders(mixed, ["ZOOM"]);
    const mixedProviders = new Set(mixed.citations.map((c) => c.provider));
    if (!mixedProviders.has("GMAIL") && !mixedProviders.has("GOOGLE_CALENDAR")) {
      throw new Error(
        `mixed proof missing existing mocked provider; got ${Array.from(mixedProviders).join(",")}`,
      );
    }
    assertContains(mixed, /board offsite|pilot discount|pricing recap|follow-up|follow up/i);

    const headSha = sh("git", ["rev-parse", "HEAD"], process.env);
    const proof = {
      connector: "Zoom",
      slug: "zoom",
      prNumber: 86,
      prUrl: "https://github.com/joi-fairshare/cobrain-os/pull/86",
      model: process.env["OLLAMA_MODEL"],
      ranAt: new Date().toISOString(),
      paidAiFallbackUsed: false,
      evidenceSource: "mock dev data seeded into throwaway pgvector with seeded semantic_search routing and Ollama composer",
      results: [zoomOnly, mixed],
      audit: {
        command,
        nonSecretEnvironment: {
          NODE_ENV: process.env["NODE_ENV"],
          COBRAIN_INFERENCE_PROVIDER: process.env["COBRAIN_INFERENCE_PROVIDER"],
          OLLAMA_MODEL: process.env["OLLAMA_MODEL"],
          OLLAMA_BASE_URL: process.env["OLLAMA_BASE_URL"] ?? "http://localhost:11434",
          paidAiFallbackUsed: false,
        },
        fixturePaths: [
          "apps/api/test/fixtures/zoom-proof-brain.ts",
          "apps/api/scripts/zoom-query-proof.ts",
        ],
        currentHeadSha: headSha,
        verifiedAt: new Date().toISOString(),
        notes:
          "Proof stores derived answers, derived citation statements, provider labels, fixture paths, and PR metadata only. No raw Zoom bodies, transcript text, meeting topics, names, emails, snippets, passcodes, file ids, or secrets are stored.",
      },
    };

    await writeJson(outPath, proof);
    await client.$disconnect();
    deps.__setQueryPrismaForTests(null);
    deps.__setQueryEmbedderForTests(null);
  } finally {
    if (dockerStarted) {
      try {
        sh("docker", ["stop", containerName], env);
      } catch {
        /* ignore */
      }
    }
  }
}

main().catch((cause) => {
  console.error(cause);
  process.exit(1);
});
