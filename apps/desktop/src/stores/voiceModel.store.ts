/** Which protocol the voice assistant uses: HTTP vision LLM (cascade) or a realtime duplex model. */
import { create } from 'zustand';
import { useDualBrainStore } from './dualBrain.store';

export type VoiceModelProtocol = 'http' | 'realtime';

const STORAGE_KEY = 'gamepilot.voice-model.protocol.v1';

function loadProtocol(): VoiceModelProtocol {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'http' ? 'http' : 'realtime';
  } catch {
    return 'realtime';
  }
}

interface VoiceModelState {
  readonly protocol: VoiceModelProtocol;
  readonly setProtocol: (protocol: VoiceModelProtocol) => void;
}

export const useVoiceModelStore = create<VoiceModelState>((set) => ({
  protocol: loadProtocol(),
  setProtocol: (protocol) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, protocol);
      if (window.localStorage.getItem('gamepilot.dual-brain.v1') === null) useDualBrainStore.getState().setEnabled(true);
    } catch {
      // Storage failure does not stop this session from using the selected protocol.
    }
    set({ protocol });
  },
}));
