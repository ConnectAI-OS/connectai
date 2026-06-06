// Local Intercom query proof runner.
//
// Uses Ollama only. Sends derived mock connector records to a local model and
// validates two proof questions:
//   1. Intercom-only support.ticket query.
//   2. Mixed Intercom plus existing mocked Gmail/Calendar data query.
//
// Usage:
//   OLLAMA_MODEL=qwen2.5:latest npx tsx scripts/dev/intercom-query-proof.ts \
//     --out ~/.agentic-workflow/joi-fairshare-cobrain-os/query-proofs/83-intercom-ollama.json
//
// No live provider credentials, paid AI APIs, raw Intercom conversation bodies,
// names, emails, snippets, subjects, transcript text, or secrets are used.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

type Provider = "INTERCOM" | "GMAIL" | "GOOGLE_CALENDAR";

interface DerivedRecord {
  provider: Provider;
  externalId: string;
  kind: string;
  derived: string;
  occurredAt: string;
}

interface ProofSpec {
  name: string;
  question: string;
  records: readonly DerivedRecord[];
  requiredCitations: ReadonlyArray<{ provider: Provider; externalId: string }>;
  requiredSignals: readonly RegExp[];
  requiredSignalDescription: string;
}

interface ModelCitation {
  provider?: string;
  externalId?: string;
}

interface ModelAnswer {
  answer?: string;
  citations?: ModelCitation[];
}

const OLLAMA_BASE_URL = process.env["OLLAMA_BASE_URL"] ?? "http://localhost:11434";
const OLLAMA_MODEL = process.env["OLLAMA_MODEL"] ?? "qwen2.5:latest";

const INTERCOM_RECORD: DerivedRecord = {
  provider: "INTERCOM",
  externalId: "ic-ticket-billing-export-2026-06-04",
  kind: "support.ticket",
  derived:
    "An Intercom support ticket says billing export is blocked for date-filtered invoices and needs a support follow-up. The durable support signal says the product gap is date-filter export reliability, the pain is finance reporting delay, and the resolution is escalation to support operations.",
  occurredAt: "2026-06-04T11:30:00Z",
};

const EXISTING_MOCK_RECORDS: readonly DerivedRecord[] = [
  {
    provider: "GMAIL",
    externalId: "acme-thread-ship",
    kind: "email.thread",
    derived:
      "A customer is unhappy with repeated shipping delays on a recent order and needs a clear operational follow-up.",
    occurredAt: "2026-05-10T10:00:00Z",
  },
  {
    provider: "GOOGLE_CALENDAR",
    externalId: "acme-q3-board-offsite",
    kind: "calendar.event",
    derived:
      "The Q3 board offsite is scheduled and needs the leadership planning packet prepared before the meeting.",
    occurredAt: "2026-06-14T15:00:00Z",
  },
];

const PROOFS: readonly ProofSpec[] = [
  {
    name: "intercom-only-query-proof",
    question: "What does Intercom show as the most urgent support follow-up?",
    records: [INTERCOM_RECORD],
    requiredCitations: [
      { provider: "INTERCOM", externalId: "ic-ticket-billing-export-2026-06-04" },
    ],
    requiredSignals: [/date.?filter/i, /billing export|finance reporting/i, /support operations|escalation/i],
    requiredSignalDescription:
      "Answer must cite the synthetic INTERCOM support.ticket and include date-filter export reliability plus escalation or finance reporting delay.",
  },
  {
    name: "mixed-data-query-proof",
    question:
      "Across Intercom and the existing mocked sources, what are the top customer follow-ups?",
    records: [INTERCOM_RECORD, ...EXISTING_MOCK_RECORDS],
    requiredCitations: [
      { provider: "INTERCOM", externalId: "ic-ticket-billing-export-2026-06-04" },
      { provider: "GMAIL", externalId: "acme-thread-ship" },
    ],
    requiredSignals: [/billing export|date.?filter|finance reporting/i, /shipping delay|operational follow-up/i],
    requiredSignalDescription:
      "Answer must use Intercom data together with preexisting mocked Gmail data.",
  },
];

function parseArgs(): { outPath: string | null } {
  const outIndex = process.argv.indexOf("--out");
  return {
    outPath: outIndex >= 0 ? (process.argv[outIndex + 1] ?? null) : null,
  };
}

function buildPrompt(spec: ProofSpec): string {
  return [
    "You are a company-brain query agent.",
    "Use only the DERIVED records below. Do not use outside knowledge.",
    "Return only JSON with this exact shape:",
    '{"answer":"...","citations":[{"provider":"INTERCOM","externalId":"..."}]}',
    "Citations must use provider and externalId exactly as shown in records.",
    `Proof requirement: ${spec.requiredSignalDescription}`,
    "",
    `Question: ${spec.question}`,
    "",
    "DERIVED_RECORDS:",
    JSON.stringify(spec.records, null, 2),
  ].join("\n");
}

function extractJson(text: string): unknown {
  const stripped = text.replace(/```json|```/gi, "");
  const start = stripped.indexOf("{");
  const end = stripped.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) return null;
  try {
    return JSON.parse(stripped.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function callOllama(spec: ProofSpec): Promise<{ raw: string; parsed: ModelAnswer }> {
  const res = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: OLLAMA_MODEL,
      stream: false,
      format: "json",
      options: { temperature: 0 },
      messages: [{ role: "user", content: buildPrompt(spec) }],
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Ollama /api/chat returned ${res.status}: ${text.slice(0, 300)}`);
  }
  const body = (await res.json()) as { message?: { content?: string } };
  const raw = body.message?.content ?? "";
  const parsed = extractJson(raw);
  return { raw, parsed: (parsed && typeof parsed === "object" ? parsed : {}) as ModelAnswer };
}

function hasCitation(answer: ModelAnswer, expected: { provider: Provider; externalId: string }): boolean {
  return (
    Array.isArray(answer.citations) &&
    answer.citations.some(
      (c) => c.provider === expected.provider && c.externalId === expected.externalId,
    )
  );
}

function validate(spec: ProofSpec, answer: ModelAnswer): string | null {
  const text = typeof answer.answer === "string" ? answer.answer : "";
  if (!text.trim()) return "Answer was empty or missing.";
  for (const citation of spec.requiredCitations) {
    if (!hasCitation(answer, citation)) {
      return `Missing citation ${citation.provider}/${citation.externalId}`;
    }
  }
  for (const signal of spec.requiredSignals) {
    if (!signal.test(text)) return `Missing expected signal ${String(signal)}`;
  }
  return null;
}

async function runProof(spec: ProofSpec) {
  const attempts: Array<{
    status: "passed" | "failed";
    reason?: string;
    answer?: ModelAnswer;
    raw_model_response?: string;
  }> = [];
  for (let i = 0; i < 3; i += 1) {
    const response = await callOllama(spec);
    const reason = validate(spec, response.parsed);
    attempts.push({
      status: reason ? "failed" : "passed",
      ...(reason ? { reason } : {}),
      answer: response.parsed,
      raw_model_response: response.raw,
    });
    if (!reason) {
      return {
        name: spec.name,
        status: "passed" as const,
        question: spec.question,
        required_signal: spec.requiredSignalDescription,
        answer: response.parsed,
        raw_model_response: response.raw,
        attempts,
      };
    }
  }
  const last = attempts[attempts.length - 1];
  return {
    name: spec.name,
    status: "failed" as const,
    question: spec.question,
    required_signal: spec.requiredSignalDescription,
    reason: last?.reason ?? "unknown validation failure",
    attempts,
  };
}

async function main(): Promise<void> {
  const { outPath } = parseArgs();
  const ranAt = new Date().toISOString();
  const results = [];
  for (const proof of PROOFS) {
    results.push(await runProof(proof));
  }

  const status = results.every((r) => r.status === "passed") ? "passed" : "failed";
  const report = {
    connector: "intercom",
    pr: 83,
    created_at: ranAt,
    ollama_base_url: OLLAMA_BASE_URL,
    model: OLLAMA_MODEL,
    paid_ai_fallback_used: false,
    status,
    command:
      "OLLAMA_MODEL=" +
      OLLAMA_MODEL +
      " npx tsx scripts/dev/intercom-query-proof.ts --out ~/.agentic-workflow/joi-fairshare-cobrain-os/query-proofs/83-intercom-ollama.json",
    proofs: results,
    synthetic_records: {
      intercom: [INTERCOM_RECORD],
      existing_mocked_connections: EXISTING_MOCK_RECORDS,
    },
  };

  const serialized = JSON.stringify(report, null, 2) + "\n";
  if (outPath) {
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, serialized, "utf8");
  }
  console.log(serialized);
  if (status !== "passed") process.exit(1);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
