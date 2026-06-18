# API Contract: Company Brain Visualizer (`/brain/value-map`)

## Contract Goal
Return a workspace-scoped, authorization-filtered graph summary for the visualizer. The payload must be safe by construction: no raw chunk text, raw user/provider identifiers, secrets, or unauthorized labels.

## Endpoint Decision (MVP)
- Dedicated endpoint is required and locked in for MVP.
- Canonical endpoint: `GET /brain/value-map`.
- Existing `/brain` read endpoints are not used directly by the visualizer in MVP.
- This endpoint owns aggregation, redaction, trace shaping, and cross-tenant isolation before response serialization.

## Query Parameters
- `mode`: `overview | relationships | value | governance | trace | gaps`
- `seed`: deterministic layout seed string
- `nodeLimit`: capped server-side, default 250, max 500
- `edgeLimit`: capped server-side, default 500, max 1200
- `source`: repeatable provider/source filter
- `type`: repeatable node type filter
- `freshness`: `new | recent | stale`
- `confidenceMin`: `0-1`
- `includeTraceForChatMessageId`: optional persisted assistant chat-message id

## Response Shape
```ts
type BrainValueMapResponse = {
  workspaceId: string;
  generatedAt: string;
  asOf: string;
  seed: string;
  limits: { nodeLimit: number; edgeLimit: number; aggregationApplied: boolean };
  metrics: {
    sourceCount: number;
    nodeCount: number;
    edgeCount: number;
    governedObjectCount: number;
    traceableChatAnswerCount: number;
    actionInfluencedCount: number;
    restrictedCount: number;
    staleClusterCount: number;
  };
  nodes: BrainValueNode[];
  edges: BrainValueEdge[];
  clusters: BrainValueCluster[];
  overlays: {
    governance?: GovernanceOverlay;
    coverage?: CoverageOverlay;
    trace?: TraceOverlay;
  };
};
```

## Node Contract
```ts
type BrainValueNode = {
  id: string;
  type:
    | "source"
    | "chunk"
    | "embedding"
    | "fact"
    | "entity"
    | "relation"
    | "summary"
    | "procedure"
    | "action"
    | "insight"
    | "chat_answer";
  label: string;
  accessState: "visible" | "redacted" | "restricted";
  clusterId: string;
  valueScore: number;
  confidence: number;
  freshness: "new" | "recent" | "stale";
  sensitivity: "standard" | "sensitive" | "restricted";
  sourceProvider?: string;
  sourceKind?: string;
  lastUpdatedAt?: string;
  breadcrumbRef?: string;
  counts?: { supportingChunks?: number; supportingFacts?: number; relatedActions?: number };
  governance?: {
    retentionClass?: string;
    purgeable?: boolean;
    encryptionState?: "encrypted" | "unknown";
  };
};
```

## Edge Contract
```ts
type BrainValueEdge = {
  id: string;
  source: string;
  target: string;
  type:
    | "ingested_from"
    | "chunked_into"
    | "embedded_as"
    | "supports_fact"
    | "mentions_entity"
    | "relates_to"
    | "summarized_into"
    | "used_in_procedure"
    | "triggered_action"
    | "retrieved_for"
    | "supersedes"
    | "expired_by_policy"
    | "purged_from";
  strength: number;
  confidence: number;
  inferred: boolean;
  accessState: "visible" | "redacted" | "restricted";
};
```

## Backend Invariants
- Enforce workspace scope before any graph assembly.
- Enforce read permissions and row-level policy before serialization.
- Cap nodes and edges server-side; never trust client limits.
- Aggregate dense regions before transport and expose aggregate markers.
- Convert provenance to opaque `breadcrumbRef` handles only.
- Set `accessState: restricted` when authorization excludes a row but structural role is required for completeness.
- Use shell labels (`[Restricted]`, `[Redacted]`) where access prevents disclosure.
- Return explicit governance/coverage metadata overlays and partial-lineage status flags.
- Omit raw chunk text, raw URLs, emails, thread IDs, answer bodies, and full audit metadata.

## Trace Mode
- MVP trace mode is best-effort and message-scoped by persisted assistant chat message id.
- Coverage is partial when some citation lineage is missing from persisted snapshots.
- Missing provenance must be surfaced as an explicit gap, never fabricated.

## Cross-Tenant Safety
- Source and node selection happen only within `workspaceId` from authenticated context.
- The response must not include foreign workspace IDs, source labels, or breadcrumb refs.
- Tests for this path require an enforced `workspace mismatch` negative fixture.

