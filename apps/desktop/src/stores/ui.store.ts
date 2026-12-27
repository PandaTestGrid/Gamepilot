/**
 * UI store：录制状态机 + 弹层/布局等跨面板的界面状态。
 *
 * 录制是「手感」的核心（DESIGN.md §4.4），流程写在这里而不是散在组件里：
 *   off ──点录制──▶ marquee / pick ──框选或点选──▶ draft ──确认──▶ 写入 graph + 事件 ──▶ 回到 marquee
 *                                        └──取消（Esc / 点到画面外）──┘
 *
 * 拆分后本文件只做**组装 + re-export**（公开导出与 `@/stores/ui.store` 路径零改动）：
 *   - `ui/prefs.ts`          类型 / localStorage 记忆（节点大小、列数、设备 Tab、标签/历史）
 *   - `ui/context.ts`        会话叶子句柄（当前工作流 / 错误条 / 设备就绪）
 *   - `ui/recording.ts`      框选/点选/滑动/图像/OCR/录操作的入口动作
 *   - `ui/draft.ts`          录制草稿（进入/更新/取消/确认）
 *   - `ui/panes.ts`          面板显隐、右栏/抽屉/设备弹层 Tab
 *   - `ui/workflow-tabs.ts`  工作流标签 + 开始页历史 + 左右分屏
 *   - `ui/flow-canvas.ts`    画布「重新布局」
 */
import { create } from 'zustand';

import { createAiEditorActions } from './ui/ai-editor';
import { createDraftActions } from './ui/draft';
import { createFlowCanvasActions } from './ui/flow-canvas';
import { createPanesActions } from './ui/panes';
import {
  loadDeviceTab,
  loadGridColumns,
  loadGridPreview,
  loadScreenLayout,
  loadNodeScale,
  loadOpenWorkflowTabs,
  seedWorkflowHistory,
} from './ui/prefs';
import { createRecordingActions } from './ui/recording';
import { createWorkflowTabsActions } from './ui/workflow-tabs';
import type { UiState } from './ui/types';

export type {
  GridColumns,
  GridPreviewPreset,
  MaterialFilter,
  NodeScale,
  ScreenLayout,
  SwipeRecordMode,
  WorkflowHistoryEntry,
} from './ui/prefs';
export {
  GRID_COLUMN_CHOICES,
  loadDeviceTab,
  NODE_SCALES,
  SCREEN_LAYOUTS,
} from './ui/prefs';
export { GRID_PREVIEW_CHOICES, GRID_PREVIEW_LABELS } from '@/lib/device/stream-policy';
export { loadGridPreview } from './ui/prefs';

/** 策略节点录制的目标/成果类型（策略面板接线时用）。 */
export type { PolicyRecResult, PolicyRecTarget } from './ui/types';

/** 工作流目录比较工具原先住在这里，已抽到 `lib/workflow-root.ts`（解 session↔ui 模块环）；
 *  这里继续 re-export，保持既有 import 路径（`lib/jump-to-run.ts` / `useLiveWorkflow` 等）不变。 */
export { withWorkflowRoot, workflowRootInList, workflowRootKey } from '@/lib/workflow/workflow-root';

export const useUiStore = create<UiState>()((set, get) => ({
  // ---- 录制态 ----
  recordMode: 'off',
  recordKind: 'template',
  pickSize: 120,
  controlMode: true,
  recordActionMode: false,
  draft: null,
  sequence: 1,

  // ---- 面板 / 弹层 / 偏好 ----
  materialFilter: 'all',
  nodeScale: loadNodeScale(),
  gridColumns: loadGridColumns(),
  gridPreview: loadGridPreview(),
  screenLayout: loadScreenLayout(),
  materialOpen: true,
  leftPaneOpen: true,
  editorPaneOpen: true,
  flowDockOpen: false,
  flowDockTab: 'config',
  rightPaneOpen: true,
  chatOpen: false,
  settingsOpen: false,
  settingsTab: 'general',
  flowGlobalSettingsOpen: false,
  devicePopoverOpen: false,
  deviceTab: loadDeviceTab(),
  rightTab: 'library',
  dockTab: 'events',
  dockOpen: false,

  // ---- 工作流标签 / 开始页 / 画布重排 ----
  openWorkflowTabs: loadOpenWorkflowTabs(),
  startPageOpen: true,
  workflowHistory: seedWorkflowHistory(),
  workflowSplitOpen: false,
  flowRelayoutGeneration: 0,

  // ---- 录制引导（把录制结果写进哪个 flow 步骤/槽位或策略节点槽位） ----
  pendingFlowRecStepId: null,
  pendingFlowRecSlot: null,
  pendingPolicyRec: null,
  policyRecResult: null,
  pendingFlowClickRegionStepId: null,
  pendingFlowClickCoordStepId: null,
  pendingFlowSwipeStepId: null,
  pendingFlowSwipeMode: 'track',

  // ---- 动作（按职责拆在 ui/*，这里只组装） ----
  ...createRecordingActions(set, get),
  ...createDraftActions(set, get),
  ...createAiEditorActions(set, get),
  ...createPanesActions(set, get),
  ...createWorkflowTabsActions(set, get),
  ...createFlowCanvasActions(set, get),
}));
