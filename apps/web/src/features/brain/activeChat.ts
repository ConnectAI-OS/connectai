const ACTIVE_CHAT_STORAGE_KEY = "connectai-active-chat-id";
const PENDING_CHAT_STORAGE_KEY = "connectai-pending-chat";

export const NEW_CHAT_EVENT = "connectai:new-chat";
export const ACTIVE_CHAT_CHANGED_EVENT = "connectai:active-chat-changed";

export type PendingChat = {
  question: string;
  createdAt: string;
};

export function readStoredActiveChatId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(ACTIVE_CHAT_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function storeActiveChatId(id: string, options: { notify?: boolean } = {}): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(ACTIVE_CHAT_STORAGE_KEY, id);
    window.localStorage.removeItem(PENDING_CHAT_STORAGE_KEY);
    if (options.notify ?? true) {
      window.dispatchEvent(new CustomEvent(ACTIVE_CHAT_CHANGED_EVENT));
    }
  } catch {
    // Storage can be unavailable in private browsing; persistence is best effort.
  }
}

export function clearStoredActiveChatId(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(ACTIVE_CHAT_STORAGE_KEY);
    window.localStorage.removeItem(PENDING_CHAT_STORAGE_KEY);
  } catch {
    // Storage can be unavailable in private browsing; persistence is best effort.
  }
}

export function readStoredPendingChat(): PendingChat | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(PENDING_CHAT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingChat>;
    if (typeof parsed.question !== "string" || parsed.question.trim().length === 0) return null;
    if (typeof parsed.createdAt !== "string") return null;
    return { question: parsed.question, createdAt: parsed.createdAt };
  } catch {
    return null;
  }
}

export function storePendingChat(question: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PENDING_CHAT_STORAGE_KEY, JSON.stringify({ question, createdAt: new Date().toISOString() }));
  } catch {
    // Storage can be unavailable in private browsing; persistence is best effort.
  }
}

export function clearStoredPendingChat(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(PENDING_CHAT_STORAGE_KEY);
  } catch {
    // Storage can be unavailable in private browsing; persistence is best effort.
  }
}

export function requestNewChat(): void {
  clearStoredActiveChatId();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(NEW_CHAT_EVENT));
  }
}
