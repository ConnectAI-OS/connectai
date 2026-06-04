// The REAL `answer_question` query tool body (stage/queryable-demo).
//
// DESIGN CHOICE (documented): the real retrieval + grounding body lives HERE in
// apps/api, NOT in @connectai/tool-bus. The tool-bus stays framework-light: it
// owns the typed pipeline (auth, approval, audit, execute) and the registry, but
// it does NOT depend on @connectai/database or @connectai/inference. apps/api already
// depends on both, so the body that needs the F1-scoped prisma + the F3
// inference chokepoint is defined here and registered into the shared tool-bus
// registry at boot (buildServer). The tool is dispatched through the bus the
// same as every other tool (dispatchToolCall via dispatchQueryTool); there is no
// bypass. This also sidesteps a package-dependency cycle (vault -> database, and
// tool-bus -> vault), which adding inference/database to tool-bus would risk.
//
// What the body does:
//   1. Retrieve the workspace's current APPROVED BrainFact rows via the F1-scoped
//      `prisma`. The query MUST carry `workspaceId` (the tenancy backstop runs
//      under the request's ALS context). A cheap keyword pre-filter narrows the
//      set when the question shares tokens with a fact; otherwise all current
//      facts are passed (small at MVP). Full hybrid pgvector retrieval is a
//      documented FOLLOW-UP, not built here.
//   2. Build a grounding prompt (answer ONLY from the provided facts; cite; admit
//      when the facts do not contain the answer).
//   3. Call dispatchLLMCall (Ollama in local dev) and return an AppResult
//      { answer, citations: [{statement, breadcrumb}], factsConsidered }.
//
// Privacy: the question (owner free text) is fine to store; the persistence
// redactor replaces it with a sentinel before any ledger hash anyway, and the
// facts are DERIVED statements (no raw bodies). See .claude/rules/database.md.

import { z } from 'zod'
import { ok, err } from '@connectai/result'
import { prisma, BrainStatus } from '@connectai/database'
import { dispatchLLMCall } from '@connectai/inference'
import { defineTool, type ToolMetadata } from '@connectai/tool-bus'

export const ANSWER_QUESTION_TOOL_NAME = 'answer_question'

/** A single grounding citation surfaced to the caller. */
export interface AnswerCitation {
  readonly statement: string
  readonly breadcrumb: unknown
}

/** The tool's AppResult data shape. */
export interface AnswerQuestionResult {
  readonly answer: string
  readonly citations: readonly AnswerCitation[]
  readonly factsConsidered: number
}

// Stopwords stripped from the cheap keyword pre-filter so common words do not
// match every fact. Intentionally small; the real ranking is the FOLLOW-UP.
const STOPWORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'when', 'what', 'who', 'where',
  'how', 'why', 'do', 'does', 'did', 'of', 'for', 'to', 'in', 'on', 'at', 'and',
  'or', 'our', 'we', 'i', 'my', 'me', 'this', 'that', 'with', 'about', 'be',
])

function keywords(question: string): string[] {
  return question
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w))
}

/** A loaded fact row (the columns the grounding prompt + citations need). */
interface LoadedFact {
  id: string
  statement: string
  breadcrumb: unknown
}

/**
 * Load the workspace's CURRENT APPROVED facts, scoped to `workspaceId` (the F1
 * tenancy backstop requires the predicate under the ALS context). "Current" =
 * open valid_to and not expired. A cheap keyword filter narrows the set when the
 * question shares tokens with a statement; if nothing matches we fall back to
 * the full current set so the model still has grounding to work with.
 */
async function loadGroundingFacts(
  workspaceId: string,
  question: string,
): Promise<LoadedFact[]> {
  const baseWhere = {
    workspaceId,
    status: BrainStatus.APPROVED,
    validTo: null,
    expiredAt: null,
  }

  const words = keywords(question)
  if (words.length > 0) {
    const matched = await prisma.brainFact.findMany({
      where: {
        ...baseWhere,
        OR: words.map((w) => ({
          statement: { contains: w, mode: 'insensitive' as const },
        })),
      },
      select: { id: true, statement: true, breadcrumb: true },
      take: 12,
      orderBy: { confidence: 'desc' },
    })
    if (matched.length > 0) return matched
  }

  // Fallback: the full current set (small at MVP).
  return prisma.brainFact.findMany({
    where: baseWhere,
    select: { id: true, statement: true, breadcrumb: true },
    take: 25,
    orderBy: { confidence: 'desc' },
  })
}

const SYSTEM_PROMPT =
  'You are ConnectAI. Answer ONLY from the provided company facts. ' +
  'Cite the fact you used by quoting it. If the facts do not contain the ' +
  'answer, say you do not have that information. Be concise.'

function buildUserMessage(question: string, facts: LoadedFact[]): string {
  if (facts.length === 0) {
    return (
      'Company facts:\n(none on record)\n\nQuestion: ' +
      question +
      '\n\nAnswer:'
    )
  }
  const factLines = facts
    .map((f, i) => `[F${i + 1}] ${f.statement}`)
    .join('\n')
  return (
    'Company facts:\n' +
    factLines +
    '\n\nQuestion: ' +
    question +
    '\n\nAnswer using only the facts above and cite the fact(s) you used:'
  )
}

/**
 * The `answer_question` tool: a real workspace-grounded Q&A over BrainFacts via
 * the F3 inference chokepoint. Registered at boot and dispatched through the bus.
 */
export const answerQuestionTool: ToolMetadata = defineTool({
  name: ANSWER_QUESTION_TOOL_NAME,
  kind: 'QUERY',
  requirements: { capability: 'brain.read', access: 'READ' },
  description:
    'Answer a natural-language question grounded ONLY in the workspace company brain (approved facts), with citations. Declines when the facts do not contain the answer.',
  inputSchema: {
    question: z.string().min(1),
  },
  audit: {
    externalSystem: null,
    verbInferrer: () => 'QUERY',
    entityIdInferrer: () => null,
  },
  persistence: {
    // The owner's free-text question is replaced by a sentinel before any ledger
    // hash (a sensitive question must not land in the ledger). Build a fresh
    // allow-listed object (no spread) so no model-attached key passes through.
    input: () => ({ question: '[REDACTED:question]' }),
  },
  requiresApproval: false,
  execute: async (input, ctx) => {
    const question = input.question

    let facts: LoadedFact[]
    try {
      facts = await loadGroundingFacts(ctx.workspaceId, question)
    } catch (e) {
      return err({
        code: 'ANSWER_RETRIEVAL_FAILED',
        message: 'Failed to load grounding facts for the workspace.',
        statusHint: 500,
        details: { error: e instanceof Error ? e.message : String(e) },
      })
    }

    const llm = await dispatchLLMCall({
      workspaceId: ctx.workspaceId,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: buildUserMessage(question, facts) }],
      kind: 'query',
      // Reasoning models (qwen3.5) spend tokens on a thinking phase before the
      // final answer; give the call enough budget to reach the content.
      maxTokens: 768,
    })

    if (!llm.ok) {
      return err(llm.error)
    }

    const data: AnswerQuestionResult = {
      answer: llm.data.finalText.trim(),
      citations: facts.map((f) => ({
        statement: f.statement,
        breadcrumb: f.breadcrumb,
      })),
      factsConsidered: facts.length,
    }
    return ok(data)
  },
})
