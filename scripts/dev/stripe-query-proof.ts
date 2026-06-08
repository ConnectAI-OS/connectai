import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

type Provider = 'STRIPE' | 'GMAIL' | 'GOOGLE_CALENDAR';

export interface ProofRecord {
  provider: Provider;
  externalId: string;
  kind: string;
  derived: string;
  occurredAt: string;
}

export interface ProofCitation {
  provider: Provider;
  externalId: string;
}

export interface ProofAnswer {
  answer: string;
  citations: ProofCitation[];
}

export interface ProofCase {
  name: string;
  question: string;
  requiredSignal: string;
  requiredProviders: Provider[];
  requiredTerms: string[];
  evidence: ProofRecord[];
}

interface ProofAttempt {
  status: 'passed' | 'failed';
  answer: ProofAnswer | null;
  rawModelResponse: string;
  validation: string[];
}

interface ProofResult {
  name: string;
  status: 'passed' | 'failed';
  question: string;
  required_signal: string;
  requiredProviders: Provider[];
  answer: ProofAnswer | null;
  raw_model_response: string;
  attempts: ProofAttempt[];
}

interface OllamaChatResponse {
  message?: { content?: unknown };
}

const DEFAULT_OUT =
  '~/.agentic-workflow/joi-fairshare-cobrain-os/query-proofs/87-stripe-ollama.json';

const STRIPE_RECORD: ProofRecord = {
  provider: 'STRIPE',
  externalId: 'stripe-invoice-retention-risk',
  kind: 'payment',
  derived:
    'Stripe payment signal says a recurring invoice is past due, amount class enterprise, currency USD, failure signal failed payment, churn signal at risk, and LTV signal high.',
  occurredAt: '2026-06-02T12:00:00Z',
};

const GMAIL_OFFSITE_RECORD: ProofRecord = {
  provider: 'GMAIL',
  externalId: 'acme-thread-offsite',
  kind: 'email.thread',
  derived:
    'The team discussed logistics for the Q3 board offsite, including the agenda and travel plans.',
  occurredAt: '2026-05-15T09:00:00Z',
};

const CALENDAR_OFFSITE_RECORD: ProofRecord = {
  provider: 'GOOGLE_CALENDAR',
  externalId: 'acme-event-offsite',
  kind: 'calendar.event',
  derived:
    'A calendar event for the Q3 board offsite is scheduled, a leadership planning session with several attendees.',
  occurredAt: '2026-07-10T16:00:00Z',
};

export function buildStripeProofCases(): ProofCase[] {
  return [
    {
      name: 'stripe-only-query-proof',
      question: 'What does Stripe show about failed payments, churn risk, and LTV?',
      requiredSignal:
        'Answer must cite the synthetic STRIPE payment record and include failed payment, churn or at-risk status, and LTV or enterprise value.',
      requiredProviders: ['STRIPE'],
      requiredTerms: ['failed payment', 'churn|at risk', 'LTV|enterprise'],
      evidence: [STRIPE_RECORD],
    },
    {
      name: 'mixed-data-query-proof',
      question:
        'Across Stripe and the existing mocked sources, what revenue risk and planning follow-ups should we know about?',
      requiredSignal:
        'Answer must use Stripe payment data together with preexisting mocked Gmail and Google Calendar data.',
      requiredProviders: ['STRIPE', 'GMAIL', 'GOOGLE_CALENDAR'],
      requiredTerms: ['stripe', 'failed payment|past due|churn', 'offsite|planning'],
      evidence: [STRIPE_RECORD, GMAIL_OFFSITE_RECORD, CALENDAR_OFFSITE_RECORD],
    },
  ];
}

export function validateProofAnswer(proofCase: ProofCase, answer: ProofAnswer): string[] {
  const failures: string[] = [];
  const allowed = new Set(proofCase.evidence.map((r) => `${r.provider}/${r.externalId}`));
  const citedProviders = new Set(answer.citations.map((c) => c.provider));

  for (const provider of proofCase.requiredProviders) {
    if (!citedProviders.has(provider)) failures.push(`missing citation for provider ${provider}`);
  }
  for (const citation of answer.citations) {
    if (!allowed.has(`${citation.provider}/${citation.externalId}`)) {
      failures.push(`citation not in evidence ${citation.provider}/${citation.externalId}`);
    }
  }
  for (const term of proofCase.requiredTerms) {
    const re = new RegExp(term, 'i');
    if (!re.test(answer.answer)) failures.push(`answer missing required term ${term}`);
  }
  return failures;
}

function parseAnswer(text: string): ProofAnswer | null {
  const cleaned = text.replace(/```json|```/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as {
      answer?: unknown;
      citations?: Array<{ provider?: unknown; externalId?: unknown }>;
    };
    if (typeof parsed.answer !== 'string' || !Array.isArray(parsed.citations)) return null;
    const citations: ProofCitation[] = [];
    for (const citation of parsed.citations) {
      if (
        citation.provider === 'STRIPE' ||
        citation.provider === 'GMAIL' ||
        citation.provider === 'GOOGLE_CALENDAR'
      ) {
        if (typeof citation.externalId === 'string') {
          citations.push({ provider: citation.provider, externalId: citation.externalId });
        }
      }
    }
    return { answer: parsed.answer, citations };
  } catch {
    return null;
  }
}

export function buildProofPrompt(proofCase: ProofCase, previousFailures: string[] = []): string {
  const evidence = proofCase.evidence
    .map(
      (r) =>
        `- provider=${r.provider} externalId=${r.externalId} kind=${r.kind} occurredAt=${r.occurredAt}\n  derived=${r.derived}`,
    )
    .join('\n');
  const requiredCitationObjects = proofCase.requiredProviders
    .map((provider) => {
      const record = proofCase.evidence.find((r) => r.provider === provider);
      if (!record) throw new Error(`No evidence record for required provider ${provider}`);
      return `{ "provider": "${record.provider}", "externalId": "${record.externalId}" }`;
    })
    .join(',\n    ');
  const retry = previousFailures.length
    ? `\nPrevious answer failed validation: ${previousFailures.join('; ')}\n`
    : '';
  return `Question: ${proofCase.question}

Use only this derived evidence:
${evidence}
${retry}
Return strict JSON only, with this shape:
{
  "answer": "one concise paragraph",
  "citations": [
    ${requiredCitationObjects}
  ]
}

Rules:
- Cite every required provider exactly once or more: ${proofCase.requiredProviders.join(', ')}.
- Include these citation objects exactly: ${requiredCitationObjects}.
- Use only provider and externalId pairs present in the evidence.
- Do not invent names, emails, payment method details, invoice line text, receipt URLs, or secrets.`;
}

async function callOllama(args: {
  baseUrl: string;
  model: string;
  proofCase: ProofCase;
  previousFailures?: string[];
}): Promise<string> {
  const timeoutMs = Number(process.env['OLLAMA_PROOF_TIMEOUT_MS'] ?? '300000');
  const response = await fetch(`${args.baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model: args.model,
      stream: false,
      think: false,
      options: { temperature: 0, num_predict: 300 },
      messages: [
        {
          role: 'system',
          content:
            'You answer questions over derived company-brain evidence. Return strict JSON only.',
        },
        { role: 'user', content: buildProofPrompt(args.proofCase, args.previousFailures ?? []) },
      ],
    }),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(
      `Ollama /api/chat returned HTTP ${response.status} ${response.statusText}: ${body.slice(0, 300)}`,
    );
  }
  const data = (await response.json()) as OllamaChatResponse;
  const content = data.message?.content;
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new Error('Ollama returned an empty response');
  }
  return content;
}

async function assertOllamaReachable(baseUrl: string, model: string): Promise<void> {
  const response = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) {
    throw new Error(`Ollama /api/tags returned HTTP ${response.status} ${response.statusText}`);
  }
  const tags = (await response.json()) as { models?: Array<{ name?: unknown }> };
  const names = new Set(
    (tags.models ?? []).map((m) => m.name).filter((n): n is string => typeof n === 'string'),
  );
  if (!names.has(model)) {
    throw new Error(`Ollama model ${model} is not available. Run: ollama pull ${model}`);
  }
}

async function runProofCase(args: {
  baseUrl: string;
  model: string;
  proofCase: ProofCase;
}): Promise<ProofResult> {
  const attempts: ProofAttempt[] = [];
  let previousFailures: string[] = [];
  for (let i = 0; i < 3; i++) {
    const raw = await callOllama({
      baseUrl: args.baseUrl,
      model: args.model,
      proofCase: args.proofCase,
      previousFailures,
    });
    const parsed = parseAnswer(raw);
    const validation = parsed
      ? validateProofAnswer(args.proofCase, parsed)
      : ['model response was not parseable JSON'];
    const status = validation.length === 0 ? 'passed' : 'failed';
    attempts.push({ status, answer: parsed, rawModelResponse: raw, validation });
    if (status === 'passed') {
      return {
        name: args.proofCase.name,
        status,
        question: args.proofCase.question,
        required_signal: args.proofCase.requiredSignal,
        requiredProviders: args.proofCase.requiredProviders,
        answer: parsed,
        raw_model_response: raw,
        attempts,
      };
    }
    previousFailures = validation;
  }
  const last = attempts[attempts.length - 1];
  return {
    name: args.proofCase.name,
    status: 'failed',
    question: args.proofCase.question,
    required_signal: args.proofCase.requiredSignal,
    requiredProviders: args.proofCase.requiredProviders,
    answer: last?.answer ?? null,
    raw_model_response: last?.rawModelResponse ?? '',
    attempts,
  };
}

function parseOutPath(argv: string[]): string {
  const idx = argv.indexOf('--out');
  const raw = idx >= 0 ? argv[idx + 1] : DEFAULT_OUT;
  if (!raw) return DEFAULT_OUT;
  return raw.startsWith('~/') ? resolve(process.env['HOME'] ?? '.', raw.slice(2)) : resolve(raw);
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function main(): Promise<void> {
  const model = process.env['OLLAMA_MODEL'] ?? 'qwen2.5:latest';
  const baseUrl = process.env['OLLAMA_BASE_URL'] ?? 'http://localhost:11434';
  const outPath = parseOutPath(process.argv.slice(2));
  const command = `OLLAMA_MODEL=${model} npx tsx scripts/dev/stripe-query-proof.ts --out ${outPath}`;
  const headSha = process.env['GIT_HEAD_SHA'] ?? 'unknown';

  try {
    await assertOllamaReachable(baseUrl, model);
  } catch (cause) {
    const blocker = {
      connector: 'stripe',
      pr: 87,
      status: 'blocked',
      blocker: 'ollama-unavailable',
      command,
      error: cause instanceof Error ? cause.message : String(cause),
      ollama_base_url: baseUrl,
      model,
      paid_ai_fallback_used: false,
      created_at: new Date().toISOString(),
    };
    await writeJson(outPath, blocker);
    throw new Error(`ollama-unavailable: ${blocker.error}`);
  }

  const proofCases = buildStripeProofCases();
  const proofs: ProofResult[] = [];
  for (const proofCase of proofCases) {
    proofs.push(await runProofCase({ baseUrl, model, proofCase }));
  }

  const status = proofs.every((p) => p.status === 'passed') ? 'passed' : 'failed';
  const output = {
    connector: 'stripe',
    pr: 87,
    created_at: new Date().toISOString(),
    ollama_base_url: baseUrl,
    model,
    paid_ai_fallback_used: false,
    status,
    command,
    proofs,
    synthetic_records: {
      stripe: [STRIPE_RECORD],
      existing_mocked_connections: [GMAIL_OFFSITE_RECORD, CALENDAR_OFFSITE_RECORD],
    },
    headSha,
    notes:
      'Proof stores derived fixture text only. No raw Stripe customer names, emails, payment method details, invoice line text, receipt URLs, provider secrets, or live Stripe data are used.',
  };
  await writeJson(outPath, output);
  if (status !== 'passed') {
    throw new Error(`Stripe Ollama proof failed; see ${outPath}`);
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((cause) => {
    console.error(cause instanceof Error ? cause.message : String(cause));
    process.exitCode = 1;
  });
}
