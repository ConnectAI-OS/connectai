import type {
  ActionDecision,
  AnswerEnvelope,
  BrainFact,
  BrainUpdateProposal,
  Citation,
  ConnectionSummary,
  Coverage,
  Freshness,
  InsightActionCard,
  LedgerEntry,
  LiveWorkItem,
  ProcedureVersion,
  WorkspaceSummary
} from "@cobrain/contracts";

const now = "2026-05-29T16:00:00.000Z";
const windowStart = "2026-05-22T16:00:00.000Z";

export const freshNow: Freshness = {
  state: "fresh",
  asOf: now,
  sourceUpdatedAt: "2026-05-29T15:52:00.000Z",
  maxAgeMinutes: 30,
  explanation: "Derived summaries were refreshed during the current seed window."
};

export const recentCoverage: Coverage = {
  completeness: "partial",
  windowStart,
  windowEnd: now,
  sources: [
    {
      provider: "gmail",
      status: "covered",
      windowStart,
      windowEnd: now,
      note: "Recent derived summaries are available. Raw provider content is not stored."
    },
    {
      provider: "google_calendar",
      status: "covered",
      windowStart,
      windowEnd: now,
      note: "Recent derived scheduling summaries are available."
    },
    {
      provider: "slack",
      status: "missing",
      note: "Recommended later, not required for this scaffold."
    }
  ],
  summary: "Gmail and Google Calendar have recent derived coverage. Other sources are not connected yet."
};

export const staleSlackCoverage: Coverage = {
  completeness: "partial",
  windowStart: "2026-05-15T16:00:00.000Z",
  windowEnd: "2026-05-22T16:00:00.000Z",
  sources: [
    {
      provider: "slack",
      status: "stale",
      windowStart: "2026-05-15T16:00:00.000Z",
      windowEnd: "2026-05-22T16:00:00.000Z",
      note: "Only stale derived channel summaries exist. Current retrieval would be flagged."
    }
  ],
  summary: "Slack has stale derived coverage and needs owner attention before current answers can trust it."
};

export const safeCitations: Citation[] = [
  {
    id: "cit_gmail_response_pattern",
    title: "Derived Gmail response pattern",
    provider: "gmail",
    breadcrumb: {
      provider: "gmail",
      sourceType: "thread_summary",
      sourceRefHash: "hash_gmail_response_pattern",
      capturedAt: "2026-05-29T15:45:00.000Z",
      safeLabel: "Recent thread cluster summary",
      privacy: "derived_durable_raw_ephemeral"
    },
    derivedSummary: "CoBrain derived that two recent inbound opportunities share a response-latency pattern. The original communication content remains outside durable storage.",
    freshness: freshNow,
    confidence: {
      score: 0.78,
      label: "Useful but review first",
      tone: "info",
      rationale: "The pattern is supported by multiple derived breadcrumbs within the recent window."
    }
  },
  {
    id: "cit_calendar_availability",
    title: "Derived calendar availability window",
    provider: "google_calendar",
    breadcrumb: {
      provider: "google_calendar",
      sourceType: "calendar_summary",
      sourceRefHash: "hash_calendar_availability",
      capturedAt: "2026-05-29T15:48:00.000Z",
      safeLabel: "Availability summary",
      privacy: "derived_durable_raw_ephemeral"
    },
    derivedSummary: "CoBrain derived that the next workweek has several open scheduling blocks. Event titles and attendees are not persisted in the fixture.",
    freshness: freshNow,
    confidence: {
      score: 0.84,
      label: "High coverage",
      tone: "success",
      rationale: "Calendar-derived availability is recent and bounded to the current owner workspace."
    }
  },
  {
    id: "cit_brain_review_preference",
    title: "Derived approval preference",
    provider: "system",
    breadcrumb: {
      provider: "system",
      sourceType: "brain_fact",
      sourceRefHash: "hash_brain_review_preference",
      capturedAt: "2026-05-29T15:50:00.000Z",
      safeLabel: "Owner decision summary",
      privacy: "derived_durable_raw_ephemeral"
    },
    derivedSummary: "CoBrain derived a review-first preference from owner decisions and redacted action metadata, not from raw communication bodies.",
    freshness: freshNow,
    confidence: {
      score: 0.72,
      label: "Owner pattern emerging",
      tone: "info",
      rationale: "The preference is useful but still needs owner confirmation before it becomes current brain knowledge."
    }
  },
  {
    id: "cit_slack_gap",
    title: "Source coverage gap",
    provider: "slack",
    breadcrumb: {
      provider: "slack",
      sourceType: "connection_event",
      sourceRefHash: "hash_slack_gap",
      capturedAt: "2026-05-29T15:51:00.000Z",
      safeLabel: "Missing source coverage",
      privacy: "derived_durable_raw_ephemeral"
    },
    derivedSummary: "CoBrain detected that internal discussion coverage is missing, so cross-source answers should label that gap until Slack is connected.",
    freshness: freshNow,
    confidence: {
      score: 0.88,
      label: "Clear coverage gap",
      tone: "success",
      rationale: "The workspace has connected core sources, but no Slack-derived summaries are available."
    }
  },
  {
    id: "cit_browser_plan",
    title: "Planned browser-use source",
    provider: "browser",
    breadcrumb: {
      provider: "browser",
      sourceType: "system_observation",
      sourceRefHash: "hash_browser_plan",
      capturedAt: "2026-05-29T15:54:00.000Z",
      safeLabel: "Browser connector planning note",
      privacy: "derived_durable_raw_ephemeral"
    },
    derivedSummary: "CoBrain can plan a browser-use check for a long-tail tool, but no session, page content, or credential material is stored in fixtures.",
    freshness: freshNow,
    confidence: {
      score: 0.57,
      label: "Plan only",
      tone: "warning",
      rationale: "This is a browser-use plan that requires owner review and a controlled login before any live step exists."
    }
  },
  {
    id: "cit_generic_weekly_signal",
    title: "Derived weekly operating signal",
    provider: "system",
    breadcrumb: {
      provider: "system",
      sourceType: "system_observation",
      sourceRefHash: "hash_weekly_operating_signal",
      capturedAt: "2026-05-29T15:57:00.000Z",
      safeLabel: "Weekly signal summary",
      privacy: "derived_durable_raw_ephemeral"
    },
    derivedSummary: "CoBrain summarized a weekly operating pattern from derived facts and coverage metadata only.",
    freshness: freshNow,
    confidence: {
      score: 0.69,
      label: "Worth tracking",
      tone: "info",
      rationale: "The signal is grounded enough to surface as awareness, not enough to propose an external action."
    }
  }
];

export const mockConnections: ConnectionSummary[] = [
  {
    id: "conn_gmail",
    provider: "gmail",
    label: "Gmail",
    mechanism: "api",
    health: "connected",
    capabilities: ["read", "propose_action", "execute_after_approval"],
    connectedAccountLabel: "Owner Gmail account",
    lastSyncedAt: "2026-05-29T15:52:00.000Z",
    coverage: recentCoverage,
    nextStep: "Continue deriving recent summaries.",
    privacy: "derived_durable_raw_ephemeral",
    planned: false
  },
  {
    id: "conn_calendar",
    provider: "google_calendar",
    label: "Google Calendar",
    mechanism: "api",
    health: "connected",
    capabilities: ["read", "propose_action", "execute_after_approval"],
    connectedAccountLabel: "Owner Calendar account",
    lastSyncedAt: "2026-05-29T15:53:00.000Z",
    coverage: recentCoverage,
    nextStep: "Use derived availability only until live execution exists.",
    privacy: "derived_durable_raw_ephemeral",
    planned: false
  },
  {
    id: "conn_slack",
    provider: "slack",
    label: "Slack",
    mechanism: "api",
    health: "needs_attention",
    capabilities: ["read"],
    connectedAccountLabel: "Workspace Slack account",
    lastSyncedAt: "2026-05-22T16:00:00.000Z",
    coverage: staleSlackCoverage,
    nextStep: "Re-auth is required before current derived summaries can be trusted.",
    privacy: "derived_durable_raw_ephemeral",
    planned: true
  },
  {
    id: "conn_granola",
    provider: "granola",
    label: "Granola",
    mechanism: "api",
    health: "recommended_gap",
    capabilities: ["read"],
    nextStep: "Recommended after the first Gmail and Calendar seed proves useful.",
    privacy: "derived_durable_raw_ephemeral",
    planned: true
  },
  {
    id: "conn_browser",
    provider: "browser",
    label: "Browser-use document stores",
    mechanism: "browser",
    health: "unavailable",
    capabilities: ["read"],
    nextStep: "Planned log-in-once capture. No browser runtime exists in this pass.",
    privacy: "derived_durable_raw_ephemeral",
    planned: true
  }
];

export interface MockPermissionRow {
  label: string;
  state: "available" | "approval_required" | "planned" | "blocked";
  note: string;
}

export interface MockConnectionDetail {
  connectionId: string;
  ownerVisibleName: string;
  description: string;
  permissionRows: MockPermissionRow[];
  autonomyRows: MockPermissionRow[];
  authState: {
    label: string;
    tone: "forest" | "ochre" | "danger" | "info" | "neutral" | "outline";
    note: string;
  };
  driftState: {
    label: string;
    tone: "forest" | "ochre" | "danger" | "info" | "neutral" | "outline";
    note: string;
  };
  plannedBackend: string[];
}

export const mockConnectionDetails: MockConnectionDetail[] = [
  {
    connectionId: "conn_gmail",
    ownerVisibleName: "Owner Gmail account",
    description: "First API source for recent derived thread summaries and the thin proof-of-action email path.",
    permissionRows: [
      {
        label: "Read recent window",
        state: "available",
        note: "Used for derived summaries and safe breadcrumbs."
      },
      {
        label: "Draft email proposal",
        state: "approval_required",
        note: "Visible as a proposal only until the owner approves."
      },
      {
        label: "Send email",
        state: "approval_required",
        note: "Planned backend execution remains gated by explicit owner approval."
      }
    ],
    autonomyRows: [
      {
        label: "Autonomous writes",
        state: "blocked",
        note: "Not allowed. External sends require owner approval."
      },
      {
        label: "Raw body retention",
        state: "blocked",
        note: "Raw provider content is transient during ingest and then dropped."
      }
    ],
    authState: {
      label: "Healthy mock session",
      tone: "forest",
      note: "OAuth is not implemented here. The planned backend will store only a vault reference."
    },
    driftState: {
      label: "API contract monitored",
      tone: "info",
      note: "API connectors use provider errors and sync health, not browser layout checks."
    },
    plannedBackend: [
      "OAuth callback creates a connection registry row and vault reference.",
      "Recent-window ingestion synthesizes summaries first, then backfills older history.",
      "Email send stays unavailable until an owner-approved proposal reaches the action service."
    ]
  },
  {
    connectionId: "conn_calendar",
    ownerVisibleName: "Owner Calendar account",
    description: "Second API source for schedule context, availability summaries, and approval-gated calendar writes.",
    permissionRows: [
      {
        label: "Read availability summaries",
        state: "available",
        note: "Only derived scheduling summaries are durable in the fixture."
      },
      {
        label: "Draft event proposal",
        state: "approval_required",
        note: "Calendar creates and updates stay proposal-only until approved."
      },
      {
        label: "Create or update event",
        state: "approval_required",
        note: "The backend action path is planned, not executable in this UI slice."
      }
    ],
    autonomyRows: [
      {
        label: "Autonomous event writes",
        state: "blocked",
        note: "Never executes without explicit owner approval."
      },
      {
        label: "Attendee and title storage",
        state: "blocked",
        note: "Private event details are redacted until a live provider refetch is needed."
      }
    ],
    authState: {
      label: "Healthy mock session",
      tone: "forest",
      note: "Calendar OAuth is represented as connected, but no provider call is wired."
    },
    driftState: {
      label: "API contract monitored",
      tone: "info",
      note: "Re-auth and provider failures will mark this source stale instead of silently serving it as current."
    },
    plannedBackend: [
      "Calendar API reads events into derived summaries scoped to one workspace.",
      "Calendar action proposals show target, operation, and redacted preview before approval.",
      "Ledger rows record metadata and hashes, never private event details."
    ]
  },
  {
    connectionId: "conn_slack",
    ownerVisibleName: "Workspace Slack account",
    description: "Recommended API connector with stale coverage, used to show re-auth and current-trust handling.",
    permissionRows: [
      {
        label: "Read channel summaries",
        state: "blocked",
        note: "Current reads are paused until the owner reconnects."
      },
      {
        label: "Draft action proposal",
        state: "planned",
        note: "Slack actions are outside the M4-M5-M8 UI slice."
      }
    ],
    autonomyRows: [
      {
        label: "Serve stale data as current",
        state: "blocked",
        note: "Answers may use last-synced derived data only with a staleness flag."
      },
      {
        label: "Post messages",
        state: "blocked",
        note: "No Slack write surface exists in this pass."
      }
    ],
    authState: {
      label: "Needs re-auth",
      tone: "ochre",
      note: "Owner action is required before new Slack data can be trusted."
    },
    driftState: {
      label: "Source stale",
      tone: "ochre",
      note: "The last good derived window remains visible, but freshness must be flagged."
    },
    plannedBackend: [
      "Failed auth flips the source to action-required.",
      "Scheduled sync keeps the last good state and retries.",
      "Retrieval marks stale Slack coverage instead of hiding the failure."
    ]
  },
  {
    connectionId: "conn_granola",
    ownerVisibleName: "Granola account",
    description: "Recommended high-signal meeting source after the first Gmail and Calendar activation moment.",
    permissionRows: [
      {
        label: "Read transcript summaries",
        state: "planned",
        note: "Meeting transcripts are recommended for GTM ingestion, not wired here."
      },
      {
        label: "Use provider diarization",
        state: "planned",
        note: "Planned ingestion consumes speaker-attributed summaries without storing raw transcripts."
      }
    ],
    autonomyRows: [
      {
        label: "External writes",
        state: "blocked",
        note: "Granola is read-only for this product slice."
      },
      {
        label: "Raw transcript retention",
        state: "blocked",
        note: "Raw meeting content is outside durable fixtures and UI storage."
      }
    ],
    authState: {
      label: "Recommended gap",
      tone: "outline",
      note: "Suggested once core seed coverage is useful."
    },
    driftState: {
      label: "No runtime yet",
      tone: "neutral",
      note: "There is no connector runtime to drift in this mock-backed pass."
    },
    plannedBackend: [
      "Add Granola as a first-class API connector after Gmail and Calendar.",
      "Ingest speaker-attributed meeting summaries into the same derived brain model.",
      "Keep raw transcript content ephemeral under the privacy posture."
    ]
  },
  {
    connectionId: "conn_browser",
    ownerVisibleName: "Owner-operated browser session",
    description: "Planned long-tail connector surface where the owner logs in once and CoBrain reuses the session later.",
    permissionRows: [
      {
        label: "Owner log in once",
        state: "planned",
        note: "The future flow captures an authenticated session, not raw passwords."
      },
      {
        label: "Read document store",
        state: "planned",
        note: "Browser-use connectors are after MVP-1 and unavailable here."
      },
      {
        label: "Act through browser",
        state: "blocked",
        note: "No browser-use action runtime exists in this pass."
      }
    ],
    autonomyRows: [
      {
        label: "Hidden autonomous browser use",
        state: "blocked",
        note: "Unavailable. The UI only shows the planned owner-visible surface."
      },
      {
        label: "Layout drift handling",
        state: "planned",
        note: "Future smoke checks flip the source to action-required when the page changes."
      }
    ],
    authState: {
      label: "Unavailable",
      tone: "neutral",
      note: "There is no remote browser, session capture, or vault write in this pass."
    },
    driftState: {
      label: "Drift checks planned",
      tone: "outline",
      note: "Future browser connectors need layout smoke checks before trusting reads."
    },
    plannedBackend: [
      "Stream a sandboxed browser to the owner for one-time login.",
      "Store only an encrypted session reference in the vault.",
      "Flip to needs attention on session expiry or layout drift."
    ]
  }
];

export const mockWorkspaceSummary: WorkspaceSummary = {
  id: "ws_founder_home",
  displayName: "Founder operating workspace",
  ownerLabel: "Workspace owner",
  timezone: "America/Los_Angeles",
  brainSeed: {
    state: "seeding",
    startedAt: "2026-05-29T15:30:00.000Z",
    recentWindowStart: windowStart,
    recentWindowEnd: now,
    fullHistoryBackfill: {
      state: "running",
      percent: 18,
      note: "Recent-window seed is usable while older derived summaries continue backfilling."
    },
    privacy: "derived_durable_raw_ephemeral"
  },
  connectionHealth: mockConnections,
  counts: {
    pendingApprovals: 5,
    proposedBrainUpdates: 1,
    liveWorkItems: 3,
    ledgerEntriesToday: 9
  },
  privacy: "derived_durable_raw_ephemeral"
};

export const mockAnswer: AnswerEnvelope = {
  id: "answer_weekly_slippage",
  mode: "grounded",
  question: "What needs attention before the weekend?",
  answer: "Two derived signals need owner review: response latency rose for recent inbound opportunities, and calendar availability can support a short follow-up block. CoBrain can explain the evidence, but this scaffold does not execute or send anything.",
  citations: safeCitations,
  freshness: freshNow,
  coverage: recentCoverage,
  confidence: {
    score: 0.76,
    label: "Grounded in recent coverage",
    tone: "info",
    rationale: "The answer uses recent derived summaries from connected core tools."
  },
  generatedAt: now
};

export const declinedAnswer: AnswerEnvelope = {
  id: "answer_declined_finance",
  mode: "declined",
  question: "Which invoices should be sent today?",
  declineReason: "CoBrain cannot ground this answer yet because accounting coverage is not connected in this scaffold.",
  citations: [],
  freshness: {
    state: "unknown",
    asOf: now,
    explanation: "The required source is unavailable."
  },
  coverage: {
    completeness: "blocked",
    windowStart,
    windowEnd: now,
    sources: [
      {
        provider: "system",
        status: "missing",
        note: "Accounting source is not connected."
      }
    ],
    summary: "Blocked by missing accounting coverage."
  },
  confidence: {
    score: 0,
    label: "Declined",
    tone: "neutral",
    rationale: "CoBrain should decline rather than invent unsupported business facts."
  },
  generatedAt: now
};

export const mockInsightCards: InsightActionCard[] = [
  {
    id: "card_email_reply_followup",
    cardType: "email_reply",
    section: "needs_you_now",
    kind: "executable_proposal",
    priority: "urgent",
    title: "Reply draft waiting on owner review",
    noticed: "Recent derived summaries show an inbound opportunity has waited longer than the owner-review threshold.",
    rationale: "The proposed reply uses only derived voice and response-pattern metadata. Private message content would be re-fetched live only after explicit owner review.",
    confidence: {
      score: 0.78,
      label: "Review first",
      tone: "info",
      rationale: "Multiple safe breadcrumbs support the pattern."
    },
    freshness: freshNow,
    coverage: recentCoverage,
    citations: [safeCitations[0]],
    proposedAction: {
      id: "act_email_reply_followup",
      actionType: "gmail_send",
      externalSystem: "gmail",
      connectedAccountLabel: "Owner Gmail account",
      operation: "Prepare a reply draft for owner approval",
      payloadPreview: {
        summary: "Draft a concise owner-voice reply that acknowledges the delay and offers a next step. Private contact fields and message body stay redacted.",
        redactions: ["private contact fields", "inbound body", "provider references"],
        fields: [
          {
            label: "Target system",
            value: "Gmail",
            redacted: false
          },
          {
            label: "Operation",
            value: "Send only after explicit owner approval",
            redacted: false
          },
          {
            label: "Private source fields",
            value: "Re-fetched live after approval, not stored in fixtures",
            redacted: true
          }
        ]
      },
      approvalRequired: true,
      executionMode: "requires_owner_approval",
      proposalVersion: 1,
      idempotencyKeyHash: "hash_action_email_reply_followup",
      decisionState: "pending",
      riskLevel: "high",
      canEdit: true
    },
    status: "pending_owner"
  },
  {
    id: "card_calendar_followup",
    cardType: "calendar",
    section: "proposed_actions",
    kind: "executable_proposal",
    priority: "proposed",
    title: "Draft a scheduling follow-up",
    noticed: "Derived availability suggests there is room for a short follow-up block next week.",
    rationale: "The proposal is visible so approval copy and ledger shape can be tested. Calendar writes are not executable in this pass.",
    confidence: {
      score: 0.81,
      label: "Strong source coverage",
      tone: "success",
      rationale: "Calendar coverage is recent, but owner approval is still required."
    },
    freshness: freshNow,
    coverage: recentCoverage,
    citations: [safeCitations[1]],
    proposedAction: {
      id: "act_calendar_followup",
      actionType: "calendar_create",
      externalSystem: "google_calendar",
      connectedAccountLabel: "Owner Calendar account",
      operation: "Create a tentative follow-up block after owner review",
      payloadPreview: {
        summary: "Tentative scheduling block with redacted details. No calendar mutation is available in this scaffold.",
        redactions: ["event title", "attendees", "location"],
        fields: [
          {
            label: "Target system",
            value: "Google Calendar",
            redacted: false
          },
          {
            label: "Operation",
            value: "Create tentative block after explicit owner approval",
            redacted: false
          },
          {
            label: "Private details",
            value: "Redacted until live provider refetch",
            redacted: true
          }
        ]
      },
      approvalRequired: true,
      executionMode: "requires_owner_approval",
      proposalVersion: 1,
      idempotencyKeyHash: "hash_action_calendar_followup",
      decisionState: "pending",
      riskLevel: "medium",
      canEdit: true
    },
    status: "pending_owner"
  },
  {
    id: "card_brain_update_review_first",
    cardType: "brain_update",
    section: "learning",
    kind: "brain_update",
    priority: "proposed",
    title: "Review-first voice rule",
    noticed: "Owner decisions suggest low-confidence customer-facing drafts should stay in a review-first lane.",
    rationale: "This would update derived company-brain knowledge only after owner approval and remains reversible.",
    confidence: {
      score: 0.72,
      label: "Owner pattern emerging",
      tone: "info",
      rationale: "Supported by owner decision metadata, but not enough to auto-commit as current knowledge."
    },
    freshness: freshNow,
    coverage: recentCoverage,
    citations: [safeCitations[2]],
    proposedAction: {
      id: "act_brain_update_review_first",
      actionType: "brain_update",
      externalSystem: "system",
      connectedAccountLabel: "Company Brain",
      operation: "Propose a reversible brain update",
      payloadPreview: {
        summary: "Add a review-first preference for customer-facing drafts when confidence is not high or the situation is high stakes.",
        redactions: ["decision examples", "private draft text"],
        fields: [
          {
            label: "Brain area",
            value: "Voice and autonomy permissions",
            redacted: false
          },
          {
            label: "Versioning",
            value: "Append new proposed version, keep prior version reversible",
            redacted: false
          },
          {
            label: "Private examples",
            value: "Omitted from durable fixture data",
            redacted: true
          }
        ]
      },
      approvalRequired: true,
      executionMode: "requires_owner_approval",
      proposalVersion: 1,
      idempotencyKeyHash: "hash_action_brain_update_review_first",
      decisionState: "pending",
      riskLevel: "medium",
      canEdit: true
    },
    status: "pending_owner"
  },
  {
    id: "card_connection_slack_gap",
    cardType: "connection_recommendation",
    section: "awareness",
    kind: "connection_gap",
    priority: "routine",
    title: "Slack coverage is stale",
    noticed: "The workspace has only stale Slack-derived coverage, so current cross-source answers should flag that gap.",
    rationale: "Reconnecting Slack would improve awareness, but CoBrain should keep answering from last-good derived data until the owner reconnects it.",
    confidence: {
      score: 0.88,
      label: "Clear coverage gap",
      tone: "success",
      rationale: "Connection health says the source needs attention and current summaries are unavailable."
    },
    freshness: freshNow,
    coverage: staleSlackCoverage,
    citations: [safeCitations[3]],
    proposedAction: {
      id: "act_connection_slack_reconnect",
      actionType: "connection_reconnect",
      externalSystem: "slack",
      connectedAccountLabel: "Workspace Slack account",
      operation: "Ask owner to reconnect read-only Slack coverage",
      payloadPreview: {
        summary: "Open the owner-controlled reconnect flow so future answers can use current derived Slack summaries.",
        redactions: ["workspace source references"],
        fields: [
          {
            label: "Target system",
            value: "Slack",
            redacted: false
          },
          {
            label: "Trust state",
            value: "Current data unavailable until owner reconnects",
            redacted: false
          },
          {
            label: "Private source references",
            value: "Redacted from fixture and ledger display",
            redacted: true
          }
        ]
      },
      approvalRequired: true,
      executionMode: "requires_owner_approval",
      proposalVersion: 1,
      idempotencyKeyHash: "hash_action_connection_slack_reconnect",
      decisionState: "pending",
      riskLevel: "low",
      canEdit: false
    },
    status: "open"
  },
  {
    id: "card_browser_use_plan",
    cardType: "browser_planned_action",
    section: "proposed_actions",
    kind: "executable_proposal",
    priority: "routine",
    title: "Plan a browser-use document check",
    noticed: "A long-tail document store could help answer policy questions, but there is no API connector in this scaffold.",
    rationale: "The browser-use card is a plan only: it shows what would need owner approval before any controlled browser session exists.",
    confidence: {
      score: 0.57,
      label: "Plan only",
      tone: "warning",
      rationale: "The source is not connected, and browser actions are unavailable until a future owner-controlled login flow exists."
    },
    freshness: freshNow,
    coverage: recentCoverage,
    citations: [safeCitations[4]],
    proposedAction: {
      id: "act_browser_document_check",
      actionType: "browser_planned_action",
      externalSystem: "browser",
      connectedAccountLabel: "Owner-operated browser session",
      operation: "Plan an owner-controlled browser source check",
      payloadPreview: {
        summary: "Prepare a review plan for a one-time browser session. It cannot run from this mock and stores no session data.",
        redactions: ["page content", "session reference", "credential material"],
        fields: [
          {
            label: "Target system",
            value: "Browser-use document store",
            redacted: false
          },
          {
            label: "Execution state",
            value: "Unavailable until owner opens controlled login",
            redacted: false
          },
          {
            label: "Private browser data",
            value: "Not captured or stored in this fixture",
            redacted: true
          }
        ]
      },
      approvalRequired: true,
      executionMode: "requires_owner_approval",
      proposalVersion: 1,
      idempotencyKeyHash: "hash_action_browser_document_check",
      decisionState: "pending",
      riskLevel: "high",
      canEdit: true
    },
    status: "pending_owner"
  },
  {
    id: "card_weekly_signal",
    cardType: "generic_insight",
    section: "awareness",
    kind: "read_only_insight",
    priority: "routine",
    title: "Weekly operating signal",
    noticed: "Derived coverage shows follow-up capacity improved while internal discussion coverage stayed incomplete.",
    rationale: "This is awareness only. It is surfaced for review without proposing any external mutation.",
    confidence: {
      score: 0.69,
      label: "Worth tracking",
      tone: "info",
      rationale: "The signal is grounded in derived facts, but not strong enough for an action proposal."
    },
    freshness: freshNow,
    coverage: recentCoverage,
    citations: [safeCitations[5]],
    status: "open"
  }
];

export const mockActionDecision: ActionDecision = {
  id: "decision_calendar_followup_pending",
  proposedActionId: "act_calendar_followup",
  decision: "snooze",
  decidedAt: now,
  actor: "workspace_owner",
  editSummary: "Owner deferred the proposal during scaffold review.",
  captureOnlyLearningSignal: true,
  ledgerEntryId: "ledger_decision_snooze"
};

export const mockLedgerEntries: LedgerEntry[] = [
  {
    id: "ledger_notice_response_latency",
    occurredAt: "2026-05-29T15:54:00.000Z",
    stage: "noticed",
    actor: "cobrain_loop",
    connector: "gmail",
    title: "CoBrain noticed a derived response-latency pattern",
    status: "recorded",
    redactedInputSummary: "Derived metadata and safe breadcrumbs only. No message content is stored.",
    breadcrumb: safeCitations[0].breadcrumb,
    integrityHash: "hash_ledger_notice_response_latency"
  },
  {
    id: "ledger_proposed_calendar_followup",
    occurredAt: "2026-05-29T15:56:00.000Z",
    stage: "proposed",
    actor: "cobrain_loop",
    connector: "google_calendar",
    title: "CoBrain prepared a review-only calendar proposal",
    status: "pending",
    redactedInputSummary: "Proposal preview includes target system, operation, and redacted private details.",
    breadcrumb: safeCitations[1].breadcrumb,
    integrityHash: "hash_ledger_proposed_calendar_followup"
  },
  {
    id: "ledger_decision_approved",
    occurredAt: "2026-05-29T15:57:00.000Z",
    stage: "founder_decision",
    actor: "workspace_owner",
    connector: "google_calendar",
    title: "Owner approved a redacted calendar draft",
    status: "approved",
    redactedInputSummary: "Approval captured against a redacted payload preview and hashed idempotency key. No provider content is durable.",
    outcomeSummary: "Queued for connector execution behind the owner approval gate.",
    breadcrumb: safeCitations[1].breadcrumb,
    integrityHash: "hash_ledger_decision_approved"
  },
  {
    id: "ledger_decision_edited",
    occurredAt: "2026-05-29T15:58:00.000Z",
    stage: "founder_decision",
    actor: "workspace_owner",
    connector: "gmail",
    title: "Owner edited a mock-backed outbound draft",
    status: "edited",
    redactedInputSummary: "Edit signal captured as derived metadata only. Private draft text is omitted from fixtures and UI storage.",
    outcomeSummary: "Learning signal recorded for future review. The scaffold does not execute sends.",
    breadcrumb: safeCitations[0].breadcrumb,
    integrityHash: "hash_ledger_decision_edited"
  },
  {
    id: "ledger_decision_snooze",
    occurredAt: "2026-05-29T15:59:00.000Z",
    stage: "founder_decision",
    actor: "workspace_owner",
    connector: "google_calendar",
    title: "Owner snoozed the scaffold proposal",
    status: "snoozed",
    redactedInputSummary: "Owner decision captured as a learning signal. Nothing executed.",
    outcomeSummary: "Proposal remains pending owner review.",
    breadcrumb: safeCitations[1].breadcrumb,
    integrityHash: "hash_ledger_decision_snooze"
  },
  {
    id: "ledger_decision_rejected",
    occurredAt: "2026-05-29T16:01:00.000Z",
    stage: "founder_decision",
    actor: "workspace_owner",
    connector: "gmail",
    title: "Owner rejected a proposed outbound action",
    status: "rejected",
    redactedInputSummary: "Rejection captured with rationale metadata only. No source body, draft body, or personal identifiers are stored.",
    outcomeSummary: "The proposal is closed and cannot execute from this row.",
    breadcrumb: safeCitations[0].breadcrumb,
    integrityHash: "hash_ledger_decision_rejected"
  },
  {
    id: "ledger_executed_calendar",
    occurredAt: "2026-05-29T16:03:00.000Z",
    stage: "executed",
    actor: "connector",
    connector: "google_calendar",
    title: "Connector recorded an approved calendar mutation",
    status: "executed",
    redactedInputSummary: "Connector receipt contains operation metadata, workspace scope, and a redacted provider reference.",
    outcomeSummary: "Execution receipt stored with hash-chain metadata. Private event details are not displayed.",
    breadcrumb: safeCitations[1].breadcrumb,
    integrityHash: "hash_ledger_executed_calendar"
  },
  {
    id: "ledger_executed_failed",
    occurredAt: "2026-05-29T16:05:00.000Z",
    stage: "executed",
    actor: "connector",
    connector: "gmail",
    title: "Connector failed before external mutation completed",
    status: "failed",
    redactedInputSummary: "Failure row stores connector class, retry state, and redacted source reference only.",
    outcomeSummary: "Owner approval remains attributable. The failed execution did not persist private provider content.",
    breadcrumb: safeCitations[0].breadcrumb,
    integrityHash: "hash_ledger_executed_failed"
  },
  {
    id: "ledger_outcome_calendar",
    occurredAt: "2026-05-29T16:08:00.000Z",
    stage: "outcome",
    actor: "cobrain_loop",
    connector: "google_calendar",
    title: "Outcome captured from the approved calendar action",
    status: "recorded",
    redactedInputSummary: "Outcome stores derived completion metadata and a safe provider breadcrumb.",
    outcomeSummary: "Outcome is available for future learning review, but MVP-0 does not write brain changes from it.",
    breadcrumb: safeCitations[1].breadcrumb,
    integrityHash: "hash_ledger_outcome_calendar"
  }
];

export const mockBrainFacts: BrainFact[] = [
  {
    id: "brain_voice_review_first_v1",
    category: "voice",
    statement: "Customer-facing replies should stay concise, specific, and clearly owned by the founder.",
    status: "superseded",
    confidence: {
      score: 0.69,
      label: "Prior version",
      tone: "neutral",
      rationale: "Retained for version history and reversible review."
    },
    version: 1,
    validFrom: "2026-05-22T16:00:00.000Z",
    validThrough: "2026-05-29T15:45:00.000Z",
    provenance: [safeCitations[0]]
  },
  {
    id: "brain_voice_review_first",
    category: "voice",
    statement: "High-stakes customer-facing moments should stay review-first until the owner confirms the pattern.",
    status: "current",
    confidence: {
      score: 0.72,
      label: "Current",
      tone: "info",
      rationale: "Derived from owner decisions, not raw source content."
    },
    version: 2,
    validFrom: "2026-05-29T15:45:00.000Z",
    supersedesId: "brain_voice_review_first_v1",
    provenance: [safeCitations[0]]
  },
  {
    id: "brain_policy_refund_exception",
    category: "policies",
    statement: "Refund exceptions and commercial concessions need owner confirmation before they are treated as policy.",
    status: "current",
    confidence: {
      score: 0.86,
      label: "Owner-confirmed policy",
      tone: "success",
      rationale: "Stored as derived policy knowledge with safe breadcrumbs."
    },
    version: 1,
    validFrom: "2026-05-29T15:46:00.000Z",
    provenance: [safeCitations[0]]
  },
  {
    id: "brain_entity_design_partner_cohort",
    category: "entities",
    statement: "Design-partner accounts are grouped by onboarding stage and source coverage, not by durable raw contact details.",
    status: "current",
    confidence: {
      score: 0.8,
      label: "Useful grouping",
      tone: "info",
      rationale: "The entity pattern is derived from recent workspace summaries."
    },
    version: 1,
    validFrom: "2026-05-29T15:47:00.000Z",
    provenance: [safeCitations[0], safeCitations[1]]
  },
  {
    id: "brain_playbook_stale_source",
    category: "playbooks",
    statement: "When a source is stale, answer from the last good derived state with a visible staleness flag and a reconnection prompt.",
    status: "current",
    confidence: {
      score: 0.91,
      label: "Operational playbook",
      tone: "success",
      rationale: "Matches the connection-health behavior required for stale sources."
    },
    version: 1,
    validFrom: "2026-05-29T15:49:00.000Z",
    provenance: [safeCitations[1]]
  },
  {
    id: "brain_policy_approval_gate",
    category: "autonomy_permissions",
    statement: "External mutations require explicit owner approval and a ledger trace.",
    status: "current",
    confidence: {
      score: 1,
      label: "Policy",
      tone: "success",
      rationale: "This is a product-level operating constraint."
    },
    version: 1,
    validFrom: "2026-05-29T15:45:00.000Z",
    provenance: [safeCitations[1]]
  },
  {
    id: "brain_autonomy_live_refetch",
    category: "autonomy_permissions",
    statement: "Safe breadcrumbs may be used for live provider re-fetch only after the owner chooses a review action.",
    status: "unconfirmed",
    confidence: {
      score: 0.64,
      label: "Needs owner review",
      tone: "warning",
      rationale: "The permission boundary is visible but not authoritative yet."
    },
    version: 1,
    validFrom: "2026-05-29T15:55:00.000Z",
    provenance: [safeCitations[1]]
  }
];

export const mockProcedureVersions: ProcedureVersion[] = [
  {
    id: "proc_owner_approval_v1",
    procedureKey: "owner_approval_required",
    title: "Owner approval before external mutation",
    statement: "Before changing an external system, CoBrain must show the target system and wait for the workspace owner.",
    status: "superseded",
    version: 1,
    effectiveAt: "2026-05-22T16:00:00.000Z",
    provenance: [safeCitations[1]]
  },
  {
    id: "proc_owner_approval_v2",
    procedureKey: "owner_approval_required",
    title: "Owner approval before external mutation",
    statement: "Before any external system changes, CoBrain must show the target system, connected account label, exact operation, and redacted payload preview to the owner.",
    status: "current",
    version: 2,
    effectiveAt: "2026-05-29T15:45:00.000Z",
    supersedesId: "proc_owner_approval_v1",
    provenance: [safeCitations[1]]
  },
  {
    id: "proc_stale_source_v1",
    procedureKey: "stale_source_answering",
    title: "Answering with stale source coverage",
    statement: "If a connection is degraded or disconnected, use only the last good derived state, show the stale coverage label, and do not imply current provider access.",
    status: "current",
    version: 1,
    effectiveAt: "2026-05-29T15:50:00.000Z",
    provenance: [safeCitations[1]]
  }
];

export const mockBrainUpdateProposals: BrainUpdateProposal[] = [
  {
    id: "brain_update_review_first_language",
    targetType: "brain_fact",
    targetId: "brain_voice_review_first",
    status: "pending",
    diff: [
      {
        op: "add",
        field: "category",
        after: "voice"
      },
      {
        op: "change",
        field: "statement",
        before: "High-stakes customer-facing moments should stay review-first until the owner confirms the pattern.",
        after: "Use review-first copy when confidence is below high or when the moment is high stakes."
      }
    ],
    rationale: "The proposal captures a derived operating preference, but does not become current without owner approval.",
    citations: [safeCitations[0]],
    createdAt: now
  },
  {
    id: "brain_update_stale_source_playbook",
    targetType: "brain_fact",
    targetId: "brain_playbook_stale_source",
    status: "pending",
    diff: [
      {
        op: "add",
        field: "category",
        after: "playbooks"
      },
      {
        op: "change",
        field: "statement",
        before: "When a source is stale, answer from the last good derived state with a visible staleness flag and a reconnection prompt.",
        after: "When source coverage is stale or disconnected, answer only from last-good derived knowledge and label the coverage state in the response."
      }
    ],
    rationale: "The playbook tightens degraded-source behavior while preserving the derived-only privacy posture.",
    citations: [safeCitations[1]],
    createdAt: now
  },
  {
    id: "brain_update_reject_entity_merge",
    targetType: "brain_fact",
    targetId: "brain_entity_design_partner_cohort",
    status: "rejected",
    diff: [
      {
        op: "add",
        field: "category",
        after: "entities"
      },
      {
        op: "change",
        field: "statement",
        before: "Design-partner accounts are grouped by onboarding stage and source coverage, not by durable raw contact details.",
        after: "Merge all design-partner account records into a single entity cluster."
      }
    ],
    rationale: "The merge was rejected because the evidence only supports a cohort grouping, not a durable entity merge.",
    citations: [safeCitations[0], safeCitations[1]],
    createdAt: now
  },
  {
    id: "brain_update_autonomy_refetch",
    targetType: "brain_fact",
    targetId: "brain_autonomy_live_refetch",
    status: "approved",
    diff: [
      {
        op: "add",
        field: "category",
        after: "autonomy_permissions"
      },
      {
        op: "add",
        field: "statement",
        after: "Live breadcrumb re-fetch is review-gated and never a background autonomous action."
      }
    ],
    rationale: "Owner approval is recorded in the fixture, but no provider action is executable in the scaffold.",
    citations: [safeCitations[1]],
    createdAt: now
  }
];

export const mockLiveWorkItems: LiveWorkItem[] = [
  {
    id: "work_recent_seed",
    kind: "ingestion",
    title: "Deriving recent Gmail and Calendar summaries",
    state: "working",
    progress: 58,
    provider: "gmail",
    startedAt: "2026-05-29T15:30:00.000Z",
    etaLabel: "About 4 min",
    approvalBlocked: false
  },
  {
    id: "work_history_backfill",
    kind: "backfill",
    title: "Backfilling older derived summaries",
    state: "queued",
    progress: 18,
    provider: "google_calendar",
    etaLabel: "Runs in background",
    approvalBlocked: false
  },
  {
    id: "work_action_feed_rank",
    kind: "proposal",
    title: "Ranking pending action cards",
    state: "waiting",
    progress: 42,
    provider: "system",
    etaLabel: "Waiting on owner",
    approvalBlocked: true
  }
];

export const allFixtures = {
  workspace: mockWorkspaceSummary,
  connections: mockConnections,
  connectionDetails: mockConnectionDetails,
  answers: [mockAnswer, declinedAnswer],
  citations: safeCitations,
  insightCards: mockInsightCards,
  actionDecision: mockActionDecision,
  ledgerEntries: mockLedgerEntries,
  brainFacts: mockBrainFacts,
  procedureVersions: mockProcedureVersions,
  brainUpdateProposals: mockBrainUpdateProposals,
  liveWorkItems: mockLiveWorkItems
};
