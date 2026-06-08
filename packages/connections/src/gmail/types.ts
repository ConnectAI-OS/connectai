// Local live-conversation types for the Gmail mechanics. Reshaped from the predecessor
// communication/providers/types.ts (the `../types` the lifted search/thread imported). Trimmed to
// the EMAIL channel surface ConnectAI needs.
//
// PRIVACY (database rules section 2): the `transient*` fields are live-render-only. They are
// synthesized fresh from a live Gmail fetch and MUST NOT be written to Prisma, logs, durable queues,
// traces, browser storage, or analytics. Provider message ids are intentionally NOT part of these
// types because this surface must not persist or expose them.

export type LiveConversationChannel = "EMAIL";

export type LiveConversationSummary = {
  externalConversationId: string;
  channel: LiveConversationChannel;
  providerAccountId: string;
  lastMessageAt: Date | null;
  unread: boolean;
  /** Live-render-only subject. Do not persist. */
  transientTitle?: string;
  /** Live-render-only participant labels. Do not persist. */
  transientParticipantLabels?: string[];
};

export type LiveConversationMessage = {
  direction: "INBOUND" | "OUTBOUND";
  sentAt: Date | null;
  /** Live-render-only provider body. Do not persist. */
  transientBody: string;
  /** Live-render-only sender label. Do not persist. */
  transientSenderLabel?: string;
  /**
   * Transient-only raw From header (e.g. "Name <a@b>" or "a@b"). Feeds hashParticipant /
   * matchesIdentity inside read() and is NEVER written to a LakeRecord, Prisma, logs, queues, or
   * analytics (database rules section 2). Null when the message had no From header.
   */
  transientFrom?: string | null;
  /** Transient-only raw To header values, one per address. Same never-durable rule as transientFrom. */
  transientTo?: string[];
  /** Transient-only raw Cc header values, one per address. Same never-durable rule as transientFrom. */
  transientCc?: string[];
};

export type LiveConversationThread = {
  externalConversationId: string;
  providerAccountId: string;
  channel: LiveConversationChannel;
  messages: LiveConversationMessage[];
};
