import { create } from 'zustand';

export type SidebarView = 'workspace' | 'extensions' | 'training' | 'target-follow' | 'map';

/** Sidebar navigation must not activate or close editor documents. */
export const useSidebarViewStore = create<{
  view: SidebarView;
  select: (view: SidebarView) => void;
}>((set) => ({ view: 'workspace', select: (view) => set({ view }) }));
