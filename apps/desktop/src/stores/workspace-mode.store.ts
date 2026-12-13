import { create } from 'zustand';

/** Active document family; each project store owns its open documents independently. */
export type WorkspaceMode = 'training' | 'map' | 'target-follow' | 'extension';

interface WorkspaceModeState {
  readonly mode: WorkspaceMode | null;
  readonly open: (mode: WorkspaceMode) => void;
  readonly close: () => void;
}

export const useWorkspaceModeStore = create<WorkspaceModeState>((set) => ({
  mode: null,
  open: (mode) => set({ mode }),
  close: () => set({ mode: null }),
}));
