// Gmail mechanics barrel.

export {
  GMAIL_OMNICHANNEL_SCOPES,
  normalizeOAuthScopes,
  hasRequiredGmailOmnichannelScopes,
} from "./scopes.js";

export {
  buildGmailConversationSearchQuery,
  parseGmailConversationSummary,
  searchGmailConversationsForAccount,
  listGmailHistoryDelta,
  getGmailProfileHistoryId,
} from "./search.js";
export type {
  GmailSearchTransport,
  GmailSearchRepository,
  GmailSearchWindow,
  GmailHistoryDelta,
} from "./search.js";

export {
  parseGmailThread,
  fetchGmailConversation,
  markGmailThreadRead,
} from "./thread.js";
export type {
  GmailThreadTransport,
  GmailThreadRepository,
} from "./thread.js";

export {
  sendGmailConversationReply,
  sendGmailNewConversation,
  assertGmailReplyBody,
} from "./send.js";
export type {
  GmailReplyRepository,
  GmailNewConversationRepository,
} from "./send.js";

export type {
  LiveConversationChannel,
  LiveConversationSummary,
  LiveConversationMessage,
  LiveConversationThread,
} from "./types.js";
