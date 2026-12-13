import { create } from 'zustand';

interface TargetScreenEditState {
  /** Only the device whose target geometry is actively being edited is locked. */
  readonly deviceId: string | null;
  /** Returns owner-safe cleanup for the editor effect that acquired this lock. */
  readonly setEditing: (deviceId: string | null) => () => void;
}

/** Ephemeral interaction ownership; passive candidate overlays never acquire this lock. */
export const useTargetScreenEditStore = create<TargetScreenEditState>((set) => {
  let owner: symbol | null = null;
  return {
    deviceId: null,
    setEditing: (deviceId) => {
      const token = deviceId === null ? null : Symbol('target-screen-editor');
      owner = token;
      set({ deviceId });
      return () => {
        if (owner !== token) return;
        owner = null;
        set({ deviceId: null });
      };
    },
  };
});
