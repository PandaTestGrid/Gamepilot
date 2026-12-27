/** AI-initiated screen marks with per-mark expiry (default 10s, capped at 20s). */
import { create } from 'zustand';

import type { AiInkMark } from '@/lib/voice/ai-ink';

interface AiInkState {
  readonly marks: readonly AiInkMark[];
  readonly addMarks: (marks: readonly AiInkMark[]) => void;
  readonly clear: () => void;
  readonly prune: (now?: number) => void;
}

let pruneTimer: ReturnType<typeof setTimeout> | null = null;

function clearPruneTimer(): void {
  if (pruneTimer !== null) {
    clearTimeout(pruneTimer);
    pruneTimer = null;
  }
}

function schedulePrune(state: () => AiInkState): void {
  clearPruneTimer();
  const marks = state().marks;
  if (!marks.length) return;
  const next = Math.min(...marks.map((mark) => mark.expiresAt));
  const delay = Math.max(0, next - Date.now());
  pruneTimer = setTimeout(() => {
    pruneTimer = null;
    state().prune();
    schedulePrune(state);
  }, delay);
}

export const useAiInkStore = create<AiInkState>((set, get) => ({
  marks: [],
  addMarks: (incoming) => {
    if (!incoming.length) return;
    set((current) => ({ marks: [...current.marks, ...incoming] }));
    schedulePrune(get);
  },
  clear: () => {
    clearPruneTimer();
    set({ marks: [] });
  },
  prune: (now = Date.now()) => {
    const current = get().marks;
    const marks = current.filter((mark) => mark.expiresAt > now);
    if (marks.length !== current.length) set({ marks });
  },
}));
