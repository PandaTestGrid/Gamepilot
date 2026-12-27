/** Ephemeral screen annotations, keyed by device; cleared explicitly from the screen toolbar. */
import { create } from 'zustand';

import type { ScreenMarkupStroke } from '@/lib/device/screen-markup';

interface ScreenMarkupState {
  readonly enabled: boolean;
  readonly strokes: Readonly<Record<string, readonly ScreenMarkupStroke[]>>;
  readonly toggleEnabled: () => void;
  readonly setEnabled: (enabled: boolean) => void;
  readonly addStroke: (deviceId: string, stroke: ScreenMarkupStroke) => void;
  readonly clear: (deviceId: string) => void;
  readonly clearAll: () => void;
}

export const useScreenMarkupStore = create<ScreenMarkupState>((set) => ({
  enabled: false,
  strokes: {},
  toggleEnabled: () => set((state) => ({ enabled: !state.enabled })),
  setEnabled: (enabled) => set({ enabled }),
  addStroke: (deviceId, stroke) =>
    set((state) => ({
      strokes: {
        ...state.strokes,
        [deviceId]: [...(state.strokes[deviceId] ?? []), stroke],
      },
    })),
  clear: (deviceId) =>
    set((state) => {
      if (!state.strokes[deviceId]?.length) return state;
      return { strokes: { ...state.strokes, [deviceId]: [] } };
    }),
  clearAll: () => set({ strokes: {} }),
}));
