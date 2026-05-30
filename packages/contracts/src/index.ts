import { z } from "zod";

export const isoDateTimeSchema = z.string().datetime({ offset: true });
export const safeIdSchema = z.string().min(1).max(120).regex(/^[a-z0-9:_-]+$/i);

export const providerSchema = z.enum([
  "gmail",
  "google_calendar",
  "slack",
  "granola",
  "browser",
  "manual",
  "system"
]);

export const privacyPostureSchema = z.literal("derived_durable_raw_ephemeral");

export const confidenceToneSchema = z.enum([
  "success",
  "info",
  "warning",
  "danger",
  "neutral"
]);

export const confidenceSchema = z.object({
  score: z.number().min(0).max(1),
  label: z.string().min(1).max(80),
  tone: confidenceToneSchema,
  rationale: z.string().min(1).max(280)
});

export const freshnessStateSchema = z.enum([
  "fresh",
  "stale",
  "degraded",
  "unknown"
]);

export const freshnessSchema = z.object({
  state: freshnessStateSchema,
  asOf: isoDateTimeSchema,
  sourceUpdatedAt: isoDateTimeSchema.optional(),
  maxAgeMinutes: z.number().int().positive().optional(),
  explanation: z.string().min(1).max(260)
});

export const connectionHealthSchema = z.enum([
  "connected",
  "needs_attention",
  "recommended_gap",
  "unavailable",
  "reconnecting"
]);

export const sourceCoverageStatusSchema = z.enum([
  "covered",
  "partial",
  "stale",
  "missing",
  "unavailable"
]);

export const sourceCoverageSchema = z.object({
  provider: providerSchema,
  status: sourceCoverageStatusSchema,
  windowStart: isoDateTimeSchema.optional(),
  windowEnd: isoDateTimeSchema.optional(),
  note: z.string().min(1).max(220)
});

export const coverageSchema = z.object({
  completeness: z.enum(["full", "partial", "blocked", "unavailable"]),
  windowStart: isoDateTimeSchema,
  windowEnd: isoDateTimeSchema,
  sources: z.array(sourceCoverageSchema).min(1),
  summary: z.string().min(1).max(320)
});

export const safeBreadcrumbSchema = z.object({
  provider: providerSchema,
  sourceType: z.enum([
    "thread_summary",
    "calendar_summary",
    "meeting_summary",
    "connection_event",
    "ledger_event",
    "brain_fact",
    "system_observation"
  ]),
  sourceRefHash: z.string().min(8).max(80),
  capturedAt: isoDateTimeSchema,
  safeLabel: z.string().min(1).max(120),
  privacy: privacyPostureSchema
});

export const citationSchema = z.object({
  id: safeIdSchema,
  title: z.string().min(1).max(160),
  provider: providerSchema,
  breadcrumb: safeBreadcrumbSchema,
  derivedSummary: z.string().min(1).max(600),
  freshness: freshnessSchema,
  confidence: confidenceSchema
});

export const brainSeedStatusSchema = z.object({
  state: z.enum([
    "cold_start",
    "seeding",
    "backfilling",
    "ready",
    "degraded"
  ]),
  startedAt: isoDateTimeSchema.optional(),
  recentWindowStart: isoDateTimeSchema,
  recentWindowEnd: isoDateTimeSchema,
  fullHistoryBackfill: z.object({
    state: z.enum(["not_started", "running", "complete", "blocked"]),
    percent: z.number().min(0).max(100),
    note: z.string().min(1).max(220)
  }),
  privacy: privacyPostureSchema
});

export const connectionSummarySchema = z.object({
  id: safeIdSchema,
  provider: providerSchema,
  label: z.string().min(1).max(80),
  mechanism: z.enum(["api", "browser"]),
  health: connectionHealthSchema,
  capabilities: z.array(z.enum(["read", "propose_action", "execute_after_approval"])).min(1),
  connectedAccountLabel: z.string().min(1).max(120).optional(),
  lastSyncedAt: isoDateTimeSchema.optional(),
  coverage: coverageSchema.optional(),
  nextStep: z.string().min(1).max(180).optional(),
  privacy: privacyPostureSchema,
  planned: z.boolean().default(false)
});

export const workspaceSummarySchema = z.object({
  id: safeIdSchema,
  displayName: z.string().min(1).max(120),
  ownerLabel: z.string().min(1).max(80),
  timezone: z.string().min(1).max(80),
  brainSeed: brainSeedStatusSchema,
  connectionHealth: z.array(connectionSummarySchema).min(1),
  counts: z.object({
    pendingApprovals: z.number().int().min(0),
    proposedBrainUpdates: z.number().int().min(0),
    liveWorkItems: z.number().int().min(0),
    ledgerEntriesToday: z.number().int().min(0)
  }),
  privacy: privacyPostureSchema
});

export const answerEnvelopeSchema = z.object({
  id: safeIdSchema,
  mode: z.enum(["grounded", "declined"]),
  question: z.string().min(1).max(240),
  answer: z.string().min(1).max(1400).optional(),
  declineReason: z.string().min(1).max(420).optional(),
  citations: z.array(citationSchema),
  freshness: freshnessSchema,
  coverage: coverageSchema,
  confidence: confidenceSchema,
  generatedAt: isoDateTimeSchema
}).superRefine((value, ctx) => {
  if (value.mode === "grounded" && !value.answer) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["answer"],
      message: "Grounded answers require an answer."
    });
  }
  if (value.mode === "declined" && !value.declineReason) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["declineReason"],
      message: "Declined answers require a decline reason."
    });
  }
});

export const actionPayloadPreviewSchema = z.object({
  summary: z.string().min(1).max(320),
  redactions: z.array(z.string().min(1).max(120)).min(1),
  fields: z.array(z.object({
    label: z.string().min(1).max(80),
    value: z.string().min(1).max(180),
    redacted: z.boolean().default(false)
  })).min(1)
});

export const proposedActionSchema = z.object({
  id: safeIdSchema,
  actionType: z.enum([
    "gmail_send",
    "calendar_create",
    "calendar_update",
    "connection_reconnect",
    "brain_update",
    "browser_planned_action"
  ]),
  externalSystem: providerSchema,
  connectedAccountLabel: z.string().min(1).max(120),
  operation: z.string().min(1).max(160),
  payloadPreview: actionPayloadPreviewSchema,
  approvalRequired: z.literal(true),
  executionMode: z.literal("requires_owner_approval"),
  proposalVersion: z.number().int().positive(),
  idempotencyKeyHash: z.string().min(8).max(80),
  decisionState: z.enum([
    "pending",
    "edited",
    "approved",
    "rejected",
    "snoozed",
    "resolved",
    "undone"
  ]),
  riskLevel: z.enum(["low", "medium", "high"]),
  canEdit: z.boolean()
});

export const actionCardTypeSchema = z.enum([
  "email_reply",
  "calendar",
  "brain_update",
  "connection_recommendation",
  "browser_planned_action",
  "generic_insight"
]);

export const actionCardSectionSchema = z.enum([
  "needs_you_now",
  "proposed_actions",
  "learning",
  "awareness"
]);

export const insightActionCardSchema = z.object({
  id: safeIdSchema,
  cardType: actionCardTypeSchema,
  section: actionCardSectionSchema,
  kind: z.enum(["read_only_insight", "executable_proposal", "connection_gap", "brain_update"]),
  priority: z.enum(["urgent", "proposed", "routine"]),
  title: z.string().min(1).max(160),
  noticed: z.string().min(1).max(600),
  rationale: z.string().min(1).max(600),
  confidence: confidenceSchema,
  freshness: freshnessSchema,
  coverage: coverageSchema,
  citations: z.array(citationSchema).min(1),
  proposedAction: proposedActionSchema.optional(),
  status: z.enum(["open", "pending_owner", "resolved", "dismissed", "snoozed"])
}).superRefine((value, ctx) => {
  if (value.kind === "executable_proposal" && !value.proposedAction) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["proposedAction"],
      message: "Executable proposal cards require a proposed action."
    });
  }
});

export const actionDecisionSchema = z.object({
  id: safeIdSchema,
  proposedActionId: safeIdSchema,
  decision: z.enum(["approve", "edit", "reject", "snooze", "resolved", "undo"]),
  decidedAt: isoDateTimeSchema,
  actor: z.literal("workspace_owner"),
  editSummary: z.string().min(1).max(260).optional(),
  captureOnlyLearningSignal: z.boolean(),
  ledgerEntryId: safeIdSchema.optional()
});

export const ledgerStageSchema = z.enum([
  "noticed",
  "proposed",
  "founder_decision",
  "executed",
  "outcome"
]);

export const ledgerEntrySchema = z.object({
  id: safeIdSchema,
  occurredAt: isoDateTimeSchema,
  stage: ledgerStageSchema,
  actor: z.enum(["cobrain_loop", "workspace_owner", "connector"]),
  connector: providerSchema.optional(),
  title: z.string().min(1).max(180),
  status: z.enum(["pending", "approved", "edited", "rejected", "snoozed", "executed", "failed", "recorded"]),
  redactedInputSummary: z.string().min(1).max(420),
  outcomeSummary: z.string().min(1).max(320).optional(),
  breadcrumb: safeBreadcrumbSchema.optional(),
  integrityHash: z.string().min(8).max(80)
});

export const brainFactSchema = z.object({
  id: safeIdSchema,
  category: z.enum(["voice", "policies", "entities", "playbooks", "autonomy_permissions"]),
  statement: z.string().min(1).max(420),
  status: z.enum(["current", "proposed", "rejected", "superseded", "reverted", "unconfirmed"]),
  confidence: confidenceSchema,
  version: z.number().int().positive(),
  validFrom: isoDateTimeSchema,
  validThrough: isoDateTimeSchema.optional(),
  supersedesId: safeIdSchema.optional(),
  provenance: z.array(citationSchema).min(1)
});

export const procedureVersionSchema = z.object({
  id: safeIdSchema,
  procedureKey: safeIdSchema,
  title: z.string().min(1).max(160),
  statement: z.string().min(1).max(700),
  status: z.enum(["current", "proposed", "rejected", "superseded", "reverted", "unconfirmed"]),
  version: z.number().int().positive(),
  effectiveAt: isoDateTimeSchema,
  supersedesId: safeIdSchema.optional(),
  provenance: z.array(citationSchema).min(1)
});

export const brainUpdateProposalSchema = z.object({
  id: safeIdSchema,
  targetType: z.enum(["brain_fact", "procedure_version"]),
  targetId: safeIdSchema,
  status: z.enum(["pending", "approved", "rejected"]),
  diff: z.array(z.object({
    op: z.enum(["add", "remove", "change"]),
    field: z.string().min(1).max(80),
    before: z.string().max(260).optional(),
    after: z.string().max(260).optional()
  })).min(1),
  rationale: z.string().min(1).max(420),
  citations: z.array(citationSchema).min(1),
  createdAt: isoDateTimeSchema
});

export const liveWorkItemSchema = z.object({
  id: safeIdSchema,
  kind: z.enum(["ingestion", "backfill", "retrieval", "proposal", "connection"]),
  title: z.string().min(1).max(160),
  state: z.enum(["queued", "working", "waiting", "retrying", "blocked", "completed"]),
  progress: z.number().min(0).max(100),
  provider: providerSchema.optional(),
  startedAt: isoDateTimeSchema.optional(),
  etaLabel: z.string().min(1).max(80).optional(),
  approvalBlocked: z.boolean()
});

export const drawerPayloadSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("source"),
    citationId: safeIdSchema,
    summary: z.string().min(1).max(600)
  }),
  z.object({
    type: z.literal("action"),
    proposedActionId: safeIdSchema,
    summary: z.string().min(1).max(420)
  }),
  z.object({
    type: z.literal("ledger"),
    ledgerEntryId: safeIdSchema,
    summary: z.string().min(1).max(420)
  }),
  z.object({
    type: z.literal("brain_fact"),
    brainFactId: safeIdSchema,
    summary: z.string().min(1).max(420)
  }),
  z.object({
    type: z.literal("connection"),
    connectionId: safeIdSchema,
    summary: z.string().min(1).max(420)
  }),
  z.object({
    type: z.literal("live_work"),
    liveWorkItemId: safeIdSchema,
    summary: z.string().min(1).max(420)
  })
]);

export const apiErrorSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
  details: z.unknown().optional()
});

export const apiSuccessSchema = <TData extends z.ZodTypeAny>(data: TData) =>
  z.object({
    ok: z.literal(true),
    data
  });

export const apiFailureSchema = z.object({
  ok: z.literal(false),
  error: apiErrorSchema
});

export const apiResponseSchema = <TData extends z.ZodTypeAny>(data: TData) =>
  z.discriminatedUnion("ok", [apiSuccessSchema(data), apiFailureSchema]);

export type Provider = z.infer<typeof providerSchema>;
export type PrivacyPosture = z.infer<typeof privacyPostureSchema>;
export type Confidence = z.infer<typeof confidenceSchema>;
export type Freshness = z.infer<typeof freshnessSchema>;
export type Coverage = z.infer<typeof coverageSchema>;
export type SafeBreadcrumb = z.infer<typeof safeBreadcrumbSchema>;
export type Citation = z.infer<typeof citationSchema>;
export type ConnectionHealth = z.infer<typeof connectionHealthSchema>;
export type ConnectionSummary = z.infer<typeof connectionSummarySchema>;
export type BrainSeedStatus = z.infer<typeof brainSeedStatusSchema>;
export type WorkspaceSummary = z.infer<typeof workspaceSummarySchema>;
export type AnswerEnvelope = z.infer<typeof answerEnvelopeSchema>;
export type ProposedAction = z.infer<typeof proposedActionSchema>;
export type ActionCardType = z.infer<typeof actionCardTypeSchema>;
export type ActionCardSection = z.infer<typeof actionCardSectionSchema>;
export type InsightActionCard = z.infer<typeof insightActionCardSchema>;
export type ActionDecision = z.infer<typeof actionDecisionSchema>;
export type LedgerEntry = z.infer<typeof ledgerEntrySchema>;
export type BrainFact = z.infer<typeof brainFactSchema>;
export type ProcedureVersion = z.infer<typeof procedureVersionSchema>;
export type BrainUpdateProposal = z.infer<typeof brainUpdateProposalSchema>;
export type LiveWorkItem = z.infer<typeof liveWorkItemSchema>;
export type DrawerPayload = z.infer<typeof drawerPayloadSchema>;

export type ApiError = z.infer<typeof apiErrorSchema>;
export type ApiSuccess<TData> = {
  ok: true;
  data: TData;
};
export type ApiFailure = {
  ok: false;
  error: ApiError;
};
export type ApiResponse<TData> = ApiSuccess<TData> | ApiFailure;
