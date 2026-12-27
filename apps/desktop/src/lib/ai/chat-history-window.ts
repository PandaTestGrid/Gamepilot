/** Keep only a recent text-history window; tool screenshots stay in the current run only. */
export interface WindowableChatMessage {
  readonly role: 'user' | 'assistant' | 'tool';
  readonly text: string;
  readonly error: string | null;
}

export const HISTORY_MAX_MESSAGES = 24;
export const HISTORY_MAX_CHARS = 24_000;

export function recentChatHistory(
  messages: readonly WindowableChatMessage[],
  limits: { readonly maxMessages?: number; readonly maxChars?: number } = {},
): { role: 'user' | 'assistant'; content: string }[] {
  const maxMessages = limits.maxMessages ?? HISTORY_MAX_MESSAGES;
  const maxChars = limits.maxChars ?? HISTORY_MAX_CHARS;
  const out: { role: 'user' | 'assistant'; content: string }[] = [];
  let chars = 0;
  for (let index = messages.length - 1; index >= 0 && out.length < maxMessages; index -= 1) {
    const message = messages[index];
    if (!message || message.role === 'tool' || message.error || !message.text.trim()) continue;
    const content = message.text.length > maxChars ? message.text.slice(-maxChars) : message.text;
    if (out.length > 0 && chars + content.length > maxChars) break;
    out.unshift({ role: message.role, content });
    chars += content.length;
  }
  return out;
}
