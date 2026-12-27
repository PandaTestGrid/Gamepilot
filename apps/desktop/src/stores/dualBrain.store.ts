/** Direct voice mode preference and HTTP-only review status. Preserve existing storage keys. */
import { create } from 'zustand';

export type DualBrainStatus = 'idle' | 'thinking' | 'ready' | 'error';

const STORAGE_KEY = 'gamepilot.dual-brain.v1';

function loadEnabled(): boolean {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === '1' || (value === null && window.localStorage.getItem('gamepilot.voice-model.protocol.v1') !== null);
  } catch {
    return false;
  }
}

interface DualBrainState {
  readonly enabled: boolean;
  readonly sessionId: string | null;
  readonly status: DualBrainStatus;
  readonly decision: string | null;
  readonly summary: string | null;
  readonly error: string | null;
  readonly setEnabled: (enabled: boolean) => void;
  readonly beginSession: (sessionId: string) => void;
  readonly endSession: (sessionId?: string | null) => void;
  readonly setThinking: () => void;
  readonly setResult: (decision: string, summary: string) => void;
  readonly setError: (message: string) => void;
  readonly reset: () => void;
}

export const useDualBrainStore = create<DualBrainState>((set, get) => ({
  enabled: loadEnabled(),
  sessionId: null,
  status: 'idle',
  decision: null,
  summary: null,
  error: null,
  setEnabled: (enabled) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, enabled ? '1' : '0');
    } catch {
      // Storage is only a preference; the current session still follows this value.
    }
    set({ enabled });
  },
  beginSession: (sessionId) => {
    set({ sessionId, status: 'idle', decision: null, summary: null, error: null });
  },
  endSession: (sessionId) => {
    if (sessionId !== undefined && get().sessionId !== sessionId) return;
    set({ sessionId: null, status: 'idle', decision: null, summary: null, error: null });
  },
  setThinking: () => set({ status: 'thinking', error: null }),
  setResult: (decision, summary) => set({ status: 'ready', decision, summary, error: null }),
  setError: (message) => set({ status: 'error', error: message }),
  reset: () => set({ status: 'idle', decision: null, summary: null, error: null }),
}));
