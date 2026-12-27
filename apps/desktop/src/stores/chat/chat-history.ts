/** Local conversation archive. Model context assembly is handled separately in lib/ai. */
import type { ChatHistoryEntry, ChatMessage } from './chat-message';

const HISTORY_KEY = 'gamepilot.ai-history.v1';
const MAX_HISTORY = 20;
let nextHistoryId = 1;

function stripForStorage(messages: readonly ChatMessage[]): ChatMessage[] {
  return messages.map((message) => {
    const draft = message.tool?.plugin?.kind === 'draft' ? message.tool.plugin : undefined;
    if (!message.images?.length && !message.tool?.image && !draft?.spec) return message;
    return {
      ...message,
      ...(message.images?.length
        ? { images: undefined, ...(message.text.trim() ? {} : { text: '[截图]' }) }
        : {}),
      ...(message.tool ? { tool: {
        ...message.tool, image: undefined,
        ...(draft ? { plugin: { kind: draft.kind, name: draft.name } } : {}),
      } } : {}),
    };
  });
}

export function loadHistory(): ChatHistoryEntry[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    const entries = parsed.filter(
      (item): item is ChatHistoryEntry =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as ChatHistoryEntry).id === 'number' &&
        typeof (item as ChatHistoryEntry).title === 'string' &&
        Array.isArray((item as ChatHistoryEntry).messages),
    );
    nextHistoryId = Math.max(0, ...entries.map((item) => item.id)) + 1;
    return entries;
  } catch {
    return [];
  }
}

export function saveHistory(entries: readonly ChatHistoryEntry[]): void {
  try {
    window.localStorage.setItem(
      HISTORY_KEY,
      JSON.stringify(entries.map((entry) => ({ ...entry, messages: stripForStorage(entry.messages) }))),
    );
  } catch {
    // 历史存不下不影响当前会话
  }
}

export function archiveChatHistory(
  messages: readonly ChatMessage[],
  history: readonly ChatHistoryEntry[],
): ChatHistoryEntry[] | null {
  const firstUser = messages.find(
    (message) => message.role === 'user' && (message.text.trim() || message.images?.length),
  );
  if (!firstUser) {
    return null;
  }
  const entry: ChatHistoryEntry = {
    id: nextHistoryId++,
    title: firstUser.text.replace(/\s+/g, ' ').slice(0, 40) || '截图对话',
    messages: stripForStorage(messages),
    updatedAt: Date.now(),
  };
  const next = [entry, ...history].slice(0, MAX_HISTORY);
  return next;
}
