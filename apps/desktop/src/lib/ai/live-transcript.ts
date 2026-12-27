/** Ordered duplex captions. A turn stays mutable until its speaker finishes. */

export type LiveTranscriptRole = 'user' | 'assistant';

export interface LiveTranscriptEntry {
  readonly id: string;
  readonly role: LiveTranscriptRole;
  readonly text: string;
  readonly final: boolean;
}

let nextId = 0;

export function newTranscriptEntry(role: LiveTranscriptRole, text = ''): LiveTranscriptEntry {
  return { id: `${role}-${++nextId}`, role, text, final: false };
}

export function appendAssistantCaption(
  entries: readonly LiveTranscriptEntry[],
  text: string,
): LiveTranscriptEntry[] {
  if (!text) return [...entries];
  const last = entries.at(-1);
  if (last?.role === 'assistant' && !last.final) {
    return [...entries.slice(0, -1), { ...last, text: last.text + text }];
  }
  return [...entries, { ...newTranscriptEntry('assistant', text) }];
}

export function upsertUserCaption(
  entries: readonly LiveTranscriptEntry[],
  input: Pick<LiveTranscriptEntry, 'id' | 'text' | 'final'>,
): LiveTranscriptEntry[] {
  const text = input.text.trim();
  const index = entries.findIndex((entry) => entry.id === input.id);
  if (index < 0) {
    if (input.final && !text) return [...entries];
    return [...entries, { ...input, role: 'user', text }];
  }
  if (input.final && !text) {
    return entries.filter((entry) => entry.id !== input.id);
  }
  return entries.map((entry, position) =>
    position === index ? { ...entry, text, final: entry.final || input.final } : entry,
  );
}

export function finalizeCaptionRole(
  entries: readonly LiveTranscriptEntry[],
  role: LiveTranscriptRole,
): LiveTranscriptEntry[] {
  let changed = false;
  const next = entries.map((entry) => {
    if (entry.role !== role || entry.final) return entry;
    changed = true;
    return { ...entry, final: true };
  });
  return changed ? next : [...entries];
}
