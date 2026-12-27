/** AI 演练模式：设备操作只在画面上标出落点/方向，不真正执行。 */

import { create } from 'zustand';

const STORAGE_KEY = 'gamepilot.ai-dry-run.v1';

export interface DryRunMarker {
  readonly id: number;
  readonly deviceId: string;
  readonly label: string;
  readonly x?: number;
  readonly y?: number;
  readonly x2?: number;
  readonly y2?: number;
}

interface DryRunState {
  readonly enabled: boolean;
  readonly markers: Readonly<Record<string, DryRunMarker | undefined>>;
  readonly setEnabled: (enabled: boolean) => void;
  readonly toggle: () => void;
  readonly mark: (marker: Omit<DryRunMarker, 'id'>) => void;
  readonly clearMarkers: (deviceId?: string) => void;
}

let nextId = 1;

function loadEnabled(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export const useDryRunStore = create<DryRunState>()((set, get) => ({
  enabled: loadEnabled(),
  markers: {},
  setEnabled: (enabled) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, enabled ? '1' : '0');
    } catch {
      // 存不下不影响本次会话
    }
    set(enabled ? { enabled } : { enabled, markers: {} });
  },
  toggle: () => {
    get().setEnabled(!get().enabled);
  },
  mark: (marker) => {
    set((state) => ({
      markers: {
        ...state.markers,
        [marker.deviceId]: { ...marker, id: nextId++ },
      },
    }));
  },
  clearMarkers: (deviceId) => {
    set((state) => {
      if (deviceId === undefined) {
        return { markers: {} };
      }
      const next = { ...state.markers };
      delete next[deviceId];
      return { markers: next };
    });
  },
}));
