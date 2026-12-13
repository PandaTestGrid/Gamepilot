import { create } from 'zustand';

type ManagerSide = 'left' | 'right';
interface ExtensionManagerState {
  open: boolean;
  side: ManagerSide;
  show: (side?: ManagerSide) => void;
  hide: () => void;
  setSide: (side: ManagerSide) => void;
}
const KEY = 'gamepilot.extension-manager.v1';
function read(): Pick<ExtensionManagerState, 'open' | 'side'> {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? '{}') as { open?: unknown; side?: unknown };
    return { open: value.open === true, side: value.side === 'right' ? 'right' : 'left' };
  } catch { return { open: false, side: 'left' }; }
}
function persist(value: Pick<ExtensionManagerState, 'open' | 'side'>): void {
  try { localStorage.setItem(KEY, JSON.stringify(value)); } catch { /* Optional preference. */ }
}
export const useExtensionManager = create<ExtensionManagerState>((set, get) => ({
  ...read(),
  show: (side) => { const next = { open: true, side: side ?? get().side }; set(next); persist(next); },
  hide: () => { set({ open: false }); persist({ open: false, side: get().side }); },
  setSide: (side) => { set({ side }); persist({ open: get().open, side }); },
}));
