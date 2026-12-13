import { create } from 'zustand';
import type { ExtensionLocation, ExtensionPanel } from '@/lib/rpc/extensions';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';

export interface OpenExtensionPanel { extensionId: string; panel: ExtensionPanel; location: ExtensionLocation }
export const extensionPanelKey = (id: string, panel: string): string => `${id}/${panel}`;
const key = extensionPanelKey;
function savedLocation(id: string, panel: ExtensionPanel): ExtensionLocation {
  try { const value = localStorage.getItem(`gamepilot:extension-location:${key(id, panel.id)}`); if (['left', 'right', 'center', 'bottom'].includes(value ?? '')) return value as ExtensionLocation; } catch { /* storage unavailable */ }
  return panel.location;
}
interface ExtensionWorkbenchState {
  panels: OpenExtensionPanel[];
  /** 编辑区里当前显示的扩展文档（`扩展id/面板id`）；只有 mode 为 extension 时才真的可见。 */
  activeKey: string | null;
  activate: (extensionId: string, panelId: string) => void;
  open: (extensionId: string, panel: ExtensionPanel) => void;
  close: (extensionId: string, panelId: string) => void;
  relocate: (extensionId: string, panelId: string, location: ExtensionLocation) => void;
  closeExtension: (extensionId: string) => void;
}
/** 扩展面板和工作流、训练项目一样是编辑区里的一个标签；只有 `window` 才走独立窗口。 */
export const useExtensionWorkbench = create<ExtensionWorkbenchState>((set, get) => {
  const deactivate = (removed: (item: OpenExtensionPanel) => boolean): void => {
    const active = get().activeKey;
    if (active === null || !get().panels.some((item) => key(item.extensionId, item.panel.id) === active && removed(item))) return;
    set({ activeKey: null });
    if (useWorkspaceModeStore.getState().mode === 'extension') useWorkspaceModeStore.getState().close();
  };
  return {
    panels: [],
    activeKey: null,
    activate: (extensionId, panelId) => {
      set({ activeKey: key(extensionId, panelId) });
      useWorkspaceModeStore.getState().open('extension');
    },
    open: (extensionId, panel) => {
      const location = savedLocation(extensionId, panel);
      set((state) => ({ panels: [...state.panels.filter((item) => key(item.extensionId, item.panel.id) !== key(extensionId, panel.id)), { extensionId, panel, location }] }));
      if (location !== 'window') get().activate(extensionId, panel.id);
    },
    close: (id, panelId) => {
      deactivate((item) => item.extensionId === id && item.panel.id === panelId);
      set((state) => ({ panels: state.panels.filter((item) => key(item.extensionId, item.panel.id) !== key(id, panelId)) }));
    },
    closeExtension: (id) => {
      deactivate((item) => item.extensionId === id);
      set((state) => ({ panels: state.panels.filter((item) => item.extensionId !== id) }));
    },
    relocate: (id, panelId, location) => {
      try { localStorage.setItem(`gamepilot:extension-location:${key(id, panelId)}`, location); } catch { /* storage unavailable */ }
      set((state) => ({ panels: state.panels.map((item) => key(item.extensionId, item.panel.id) === key(id, panelId) ? { ...item, location } : item) }));
      if (location !== 'window') get().activate(id, panelId);
    },
  };
});
