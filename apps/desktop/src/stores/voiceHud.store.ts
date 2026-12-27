/** Persisted preference for the always-on-top voice companion bar. */
import { create } from 'zustand';

const STORAGE_KEY = 'gamepilot.voice-hud.v1';

function loadVisible(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

interface VoiceHudState {
  readonly visible: boolean;
  readonly setVisible: (visible: boolean) => void;
}

export const useVoiceHudStore = create<VoiceHudState>((set) => ({
  visible: typeof window === 'undefined' ? false : loadVisible(),
  setVisible: (visible) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, visible ? '1' : '0');
    } catch {
      // Persistence is optional; the current session still toggles the overlay.
    }
    set({ visible });
  },
}));
