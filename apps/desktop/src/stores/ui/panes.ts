/**
 * 跨面板的界面开关：素材筛选/画面栏与调试抽屉尺寸、节点大小、设备弹层 Tab、
 * 右栏 Tab、多开列数（都带 localStorage 记忆）。
 *
 * 与 store 解耦：由 ui.store 以 \createPanesActions(set, get)\ 组装。
 */
import { normalizeDeviceTab } from '@/lib/device/device-kinds';

import {
  DEVICE_TAB_KEY,
  GRID_COLUMNS_KEY,
  GRID_PREVIEW_KEY,
  NODE_SCALE_KEY,
  SCREEN_LAYOUT_KEY,
} from './prefs';
import type { UIGet, UISet, UiState } from './types';

export function createPanesActions(
  set: UISet,
  _get: UIGet,
): Pick<
  UiState,
  | 'setGridColumns'
  | 'setGridPreview'
  | 'setScreenLayout'
  | 'setMaterialFilter'
  | 'setNodeScale'
  | 'setMaterialOpen'
  | 'setLeftPaneOpen'
  | 'setEditorPaneOpen'
  | 'setFlowDockOpen'
  | 'setFlowDockTab'
  | 'openFlowConfig'
  | 'setRightPaneOpen'
  | 'setFlowGlobalSettingsOpen'
  | 'toggleFlowGlobalSettings'
  | 'toggleLeftPane'
  | 'toggleEditorPane'
  | 'toggleFlowDock'
  | 'toggleRightPane'
  | 'toggleChat'
  | 'toggleSettings'
  | 'openSettings'
  | 'setSettingsTab'
  | 'toggleDevicePopover'
  | 'setDeviceTab'
  | 'setRightTab'
  | 'toggleDock'
  | 'closeDock'
> {
  return {
    setGridColumns: (gridColumns) => {
      try {
        window.localStorage.setItem(GRID_COLUMNS_KEY, String(gridColumns));
      } catch {
        // 记不住就算了，本次会话内照常生效
      }
      set({ gridColumns });
    },
    setGridPreview: (gridPreview) => {
      try {
        window.localStorage.setItem(GRID_PREVIEW_KEY, gridPreview);
      } catch {
        // 记不住就算了，本次会话内照常生效
      }
      set({ gridPreview });
    },
    setMaterialFilter: (materialFilter) => set({ materialFilter }),
    setNodeScale: (nodeScale) => {
      try {
        window.localStorage.setItem(NODE_SCALE_KEY, nodeScale);
      } catch {
        // 记不住就算了，本次会话内照常生效
      }
      set({ nodeScale });
    },
    setMaterialOpen: (materialOpen) => set({ materialOpen }),
    setLeftPaneOpen: (leftPaneOpen) => set({ leftPaneOpen }),
    setEditorPaneOpen: (editorPaneOpen) => set({ editorPaneOpen }),
    setFlowDockOpen: (flowDockOpen) => set({ flowDockOpen }),
    setFlowDockTab: (flowDockTab) => set({ flowDockTab }),
    openFlowConfig: () => set({ flowDockOpen: true, flowDockTab: 'config' }),
    setRightPaneOpen: (rightPaneOpen) => set({ rightPaneOpen }),
    setFlowGlobalSettingsOpen: (flowGlobalSettingsOpen) => set({ flowGlobalSettingsOpen }),
    toggleFlowGlobalSettings: () =>
      set((state) => ({ flowGlobalSettingsOpen: !state.flowGlobalSettingsOpen })),
    toggleLeftPane: () => set((state) => ({ leftPaneOpen: !state.leftPaneOpen })),
    toggleEditorPane: () => set((state) => ({ editorPaneOpen: !state.editorPaneOpen })),
    toggleFlowDock: () => set((state) => ({ flowDockOpen: !state.flowDockOpen })),
    toggleRightPane: () => set((state) => ({ rightPaneOpen: !state.rightPaneOpen })),
    toggleChat: () => set((state) => ({ chatOpen: !state.chatOpen })),
    toggleSettings: () => set((state) => ({ settingsOpen: !state.settingsOpen })),
    openSettings: (tab) => set((state) => ({ settingsOpen: true, settingsTab: tab ?? state.settingsTab })),
    setSettingsTab: (settingsTab) => set({ settingsTab }),

    toggleDevicePopover: (open) => set((state) => ({ devicePopoverOpen: open ?? !state.devicePopoverOpen })),
    setDeviceTab: (deviceTab) => {
      const next = normalizeDeviceTab(deviceTab);
      try {
        window.localStorage.setItem(DEVICE_TAB_KEY, next);
      } catch {
        // 记不住就算了，本次会话内照常生效
      }
      set({ deviceTab: next });
    },
    setRightTab: (rightTab) => set({ rightTab }),
    setScreenLayout: (screenLayout) => {
      try {
        window.localStorage.setItem(SCREEN_LAYOUT_KEY, screenLayout);
      } catch {
        // 记不住就算了，本次会话内照常生效
      }
      set({ screenLayout });
    },
    toggleDock: (tab) =>
      set((state) =>
        state.dockOpen && state.dockTab === tab ? { dockOpen: false } : { dockTab: tab, dockOpen: true },
      ),
    closeDock: () => set({ dockOpen: false }),
  };
}
