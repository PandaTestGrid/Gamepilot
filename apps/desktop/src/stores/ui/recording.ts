/**
 * 录制入口动作：框选/点选点击范围、点选坐标、录滑动、录图像、OCR、录操作开关与取消。
 *
 * 与 store 解耦：由 ui.store 以 \createRecordingActions(set, get)\ 组装。
 */
import { useDeviceStore } from '@/stores/device.store';
import { useEventStore } from '@/stores/event.store';
import { useGraphStore } from '@/stores/graph.store';
import { reportSessionError } from '@/stores/session/access';
import { useSidebarViewStore } from '@/stores/sidebar-view.store';

import { currentWorkflowRoot, noWorkflowHint, sessionReady } from './context';
import type { UIGet, UISet, UiState } from './types';

/** 录制入口从画布/模块打开时，把右栏切到素材页，录完的新素材直接出现在眼前。 */
function revealMaterialsView(): void {
  useSidebarViewStore.getState().select('materials');
}

export function createRecordingActions(
  set: UISet,
  get: UIGet,
): Pick<
  UiState,
  | 'clearPendingFlowRecStep'
  | 'clearPendingFlowClickRegionStep'
  | 'clearPendingFlowClickCoordStep'
  | 'clearPendingFlowSwipeStep'
  | 'beginPickClickRegionForFlowStep'
  | 'beginPickClickCoordForFlowStep'
  | 'beginRecordSwipeForFlowStep'
  | 'beginRecordRecognizerForFlowStep'
  | 'beginOcrRecognizerCapture'
  | 'beginRecordRecognizerForPolicy'
  | 'clearPendingPolicyRec'
  | 'consumePolicyRecResult'
  | 'setRecordMode'
  | 'toggleRecording'
  | 'toggleControl'
  | 'toggleRecordAction'
  | 'cancelCaptureTools'
> {
  return {
  clearPendingFlowRecStep: () => set({ pendingFlowRecStepId: null, pendingFlowRecSlot: null }),

  clearPendingFlowClickRegionStep: () => set({ pendingFlowClickRegionStepId: null }),

  clearPendingFlowClickCoordStep: () => set({ pendingFlowClickCoordStepId: null }),

  clearPendingFlowSwipeStep: () => set({ pendingFlowSwipeStepId: null, pendingFlowSwipeMode: 'track' }),

  beginPickClickRegionForFlowStep: (stepId) => {
    if (!currentWorkflowRoot()) {
      noWorkflowHint();
      return;
    }
    const activeId = useDeviceStore.getState().activeId;
    if (!activeId || !sessionReady(activeId)) {
      reportSessionError('框选范围需先连接设备：顶部 ＋ → 选设备 → 连接，再到画面栏拖框');
      set({ devicePopoverOpen: true });
      return;
    }
    set({
      pendingFlowClickRegionStepId: stepId,
      pendingFlowClickCoordStepId: null,
      pendingFlowSwipeStepId: null,
      pendingFlowRecStepId: null,
      pendingFlowRecSlot: null,
      pendingPolicyRec: null,
      recordMode: 'marquee',
      recordActionMode: false,
      draft: null,
      materialOpen: true,
      rightPaneOpen: true,
      // 要从画面栏拖/框/点：左栏收着的话用户会以为按钮没反应
      leftPaneOpen: true,
    });
    revealMaterialsView();
    useGraphStore.getState().selectNode(stepId);
    reportSessionError(null);
    useEventStore.getState().append(activeId, 'action_executed', {
      message: '框选随机点击范围：在画面栏拖出一个矩形，松手即写入本模块',
    });
  },

  beginPickClickCoordForFlowStep: (stepId) => {
    if (!currentWorkflowRoot()) {
      noWorkflowHint();
      return;
    }
    const activeId = useDeviceStore.getState().activeId;
    if (!activeId || !sessionReady(activeId)) {
      reportSessionError('点选坐标需先连接设备：顶部 ＋ → 选设备 → 连接，再到画面栏单击落点');
      set({ devicePopoverOpen: true });
      return;
    }
    set({
      pendingFlowClickCoordStepId: stepId,
      pendingFlowClickRegionStepId: null,
      pendingFlowSwipeStepId: null,
      pendingFlowRecStepId: null,
      pendingFlowRecSlot: null,
      pendingPolicyRec: null,
      recordMode: 'pick',
      recordActionMode: false,
      draft: null,
      materialOpen: true,
      rightPaneOpen: true,
      // 要从画面栏拖/框/点：左栏收着的话用户会以为按钮没反应
      leftPaneOpen: true,
    });
    revealMaterialsView();
    useGraphStore.getState().selectNode(stepId);
    reportSessionError(null);
    useEventStore.getState().append(activeId, 'action_executed', {
      message: '点选点击坐标：在画面栏单击一次，落点即写入本模块',
    });
  },

  beginRecordSwipeForFlowStep: (stepId, mode = 'track') => {
    if (!currentWorkflowRoot()) {
      noWorkflowHint();
      return;
    }
    const activeId = useDeviceStore.getState().activeId;
    if (!activeId || !sessionReady(activeId)) {
      reportSessionError('录制滑动需先连接设备：顶部 ＋ → 选设备 → 连接，再到画面栏拖出滑动');
      set({ devicePopoverOpen: true });
      return;
    }
    set({
      pendingFlowSwipeStepId: stepId,
      pendingFlowSwipeMode: mode,
      pendingFlowClickRegionStepId: null,
      pendingFlowClickCoordStepId: null,
      pendingFlowRecStepId: null,
      pendingFlowRecSlot: null,
      pendingPolicyRec: null,
      recordMode: 'off',
      recordActionMode: false,
      controlMode: true,
      draft: null,
      materialOpen: true,
      rightPaneOpen: true,
      // 要从画面栏拖/框/点：左栏收着的话用户会以为按钮没反应
      leftPaneOpen: true,
    });
    revealMaterialsView();
    useGraphStore.getState().selectNode(stepId);
    reportSessionError(null);
    useEventStore.getState().append(activeId, 'action_executed', {
      message:
        mode === 'single'
          ? '录制单次滑动：在画面栏拖一下松手，只记起止点与时长（直线，轻点无效）'
          : '录制连续滑动：按住拖出弯线，松手写入轨迹；到终点先停 0.2 秒再松手 = 记成「按住」',
    });
  },

  beginRecordRecognizerForFlowStep: (stepId, slot) => {
    if (!currentWorkflowRoot()) {
      noWorkflowHint();
      return;
    }
    const activeId = useDeviceStore.getState().activeId;
    if (!activeId || !sessionReady(activeId)) {
      reportSessionError('录制图像需先连接设备：顶部 ＋ → 选设备 → 连接，再到画面栏框选区域');
      set({ devicePopoverOpen: true });
      return;
    }
    set({
      pendingFlowRecStepId: stepId,
      pendingFlowRecSlot: slot ?? null,
      pendingPolicyRec: null,
      pendingFlowClickRegionStepId: null,
      pendingFlowClickCoordStepId: null,
      pendingFlowSwipeStepId: null,
      recordKind: 'template',
      recordMode: 'marquee',
      recordActionMode: false,
      materialOpen: true,
      rightPaneOpen: true,
      // 要从画面栏拖/框/点：左栏收着的话用户会以为按钮没反应
      leftPaneOpen: true,
    });
    revealMaterialsView();
    useGraphStore.getState().selectNode(stepId);
    reportSessionError(null);
    useEventStore.getState().append(activeId, 'action_executed', {
      message: '录制点击目标：在画面栏拖框选 → 填名称 → 确定，将自动填入本模块',
    });
  },

  beginRecordRecognizerForPolicy: (nodeId, slot) => {
    if (!currentWorkflowRoot()) {
      noWorkflowHint();
      return;
    }
    const activeId = useDeviceStore.getState().activeId;
    if (!activeId || !sessionReady(activeId)) {
      reportSessionError('录制图像需先连接设备：顶部 ＋ → 选设备 → 连接，再到画面栏框选区域');
      set({ devicePopoverOpen: true });
      return;
    }
    set({
      // 策略回填与工作流回填互斥：同一轮框选只写一个目标
      pendingPolicyRec: { nodeId, slot },
      pendingFlowRecStepId: null,
      pendingFlowRecSlot: null,
      pendingFlowClickRegionStepId: null,
      pendingFlowClickCoordStepId: null,
      pendingFlowSwipeStepId: null,
      recordKind: 'template',
      recordMode: 'marquee',
      recordActionMode: false,
      materialOpen: true,
      rightPaneOpen: true,
      // 要从画面栏拖/框/点：左栏收着的话用户会以为按钮没反应
      leftPaneOpen: true,
    });
    revealMaterialsView();
    reportSessionError(null);
    useEventStore.getState().append(activeId, 'action_executed', {
      message: '录制识别器：在画面栏拖框选 → 填名称 → 确定，将自动填入本策略节点',
    });
  },

  clearPendingPolicyRec: () => set({ pendingPolicyRec: null }),

  consumePolicyRecResult: () => {
    const result = get().policyRecResult;
    if (result) {
      set({ policyRecResult: null });
    }
    return result;
  },

  beginOcrRecognizerCapture: (options) => {
    if (!currentWorkflowRoot()) {
      noWorkflowHint();
      return;
    }
    const activeId = useDeviceStore.getState().activeId;
    if (!activeId || !sessionReady(activeId)) {
      reportSessionError('文字识别需先连接设备：顶部 ＋ → 选设备 → 连接，再到画面栏框出要读字的区域');
      set({ devicePopoverOpen: true });
      return;
    }
    set({
      // 框出来的草稿交给 OCR 表单（RecordOverlay 只负责图像模板）
      recordKind: 'ocr',
      recordMode: 'marquee',
      recordActionMode: false,
      draft: null,
      pendingFlowRecStepId: options?.stepId ?? null,
      pendingFlowRecSlot: options?.slot ?? null,
      pendingPolicyRec: null,
      pendingFlowClickRegionStepId: null,
      pendingFlowClickCoordStepId: null,
      pendingFlowSwipeStepId: null,
      materialOpen: true,
      rightPaneOpen: true,
      // 要从画面栏拖/框/点：左栏收着的话用户会以为按钮没反应
      leftPaneOpen: true,
    });
    revealMaterialsView();
    if (options?.stepId) {
      useGraphStore.getState().selectNode(options.stepId);
    }
    reportSessionError(null);
    useEventStore.getState().append(activeId, 'action_executed', {
      message: '新建文字识别：在画面栏框出要读字的区域 → 填要识别的文字 → 保存',
    });
  },

  setRecordMode: (mode) => {
    // 没有当前工作流就不进录制（模板不知道往哪写）
    if (mode !== 'off' && !currentWorkflowRoot()) {
      noWorkflowHint();
      return;
    }
    set({
      recordMode: mode,
      // 手动切框选/点选 = 回到图像模板；文字识别走 beginOcrRecognizerCapture
      recordKind: 'template',
      // 框选/点选与录操作互斥：开启框选/点选时自动关闭录操作
      recordActionMode: mode !== 'off' ? false : get().recordActionMode,
      draft: mode === 'off' ? null : get().draft,
      pendingFlowRecStepId: mode === 'off' ? null : get().pendingFlowRecStepId,
      pendingFlowRecSlot: mode === 'off' ? null : get().pendingFlowRecSlot,
      pendingPolicyRec: mode === 'off' ? null : get().pendingPolicyRec,
      pendingFlowClickRegionStepId: mode === 'off' ? null : get().pendingFlowClickRegionStepId,
      pendingFlowClickCoordStepId: mode === 'off' ? null : get().pendingFlowClickCoordStepId,
      pendingFlowSwipeStepId: mode === 'off' ? get().pendingFlowSwipeStepId : null,
    });
  },
  toggleRecording: () => {
    if (get().recordMode === 'off' && !currentWorkflowRoot()) {
      noWorkflowHint();
      return;
    }
    set((state) => ({
      recordMode: state.recordMode === 'off' ? 'marquee' : 'off',
      recordKind: 'template',
      recordActionMode: state.recordMode === 'off' ? false : state.recordActionMode,
      draft: null,
      pendingFlowRecStepId: state.recordMode === 'off' ? state.pendingFlowRecStepId : null,
      pendingFlowRecSlot: state.recordMode === 'off' ? state.pendingFlowRecSlot : null,
      pendingPolicyRec: state.recordMode === 'off' ? state.pendingPolicyRec : null,
      pendingFlowClickRegionStepId: state.recordMode === 'off' ? state.pendingFlowClickRegionStepId : null,
      pendingFlowClickCoordStepId: state.recordMode === 'off' ? state.pendingFlowClickCoordStepId : null,
      pendingFlowSwipeStepId: state.recordMode === 'off' ? state.pendingFlowSwipeStepId : null,
    }));
  },
  toggleControl: () => set((state) => ({ controlMode: !state.controlMode })),
  toggleRecordAction: () => {
    // 录操作写的是工作流里的一条边，同样要先有当前工作流
    if (!get().recordActionMode && !currentWorkflowRoot()) {
      noWorkflowHint();
      return;
    }
    set((state) => {
      const next = !state.recordActionMode;
      // 录操作与框选/点选互斥：开启录操作时自动关闭框选/点选并清空未提交草稿
      return next
        ? {
            recordActionMode: true,
            recordMode: 'off',
            draft: null,
            pendingFlowRecStepId: null,
            pendingFlowRecSlot: null,
            pendingPolicyRec: null,
            pendingFlowClickRegionStepId: null,
            pendingFlowClickCoordStepId: null,
            pendingFlowSwipeStepId: null,
          }
        : { recordActionMode: false };
    });
  },
  cancelCaptureTools: () => {
    const state = get();
    if (
      state.recordMode === 'off' &&
      !state.recordActionMode &&
      !state.draft &&
      !state.pendingFlowRecStepId &&
      !state.pendingPolicyRec &&
      !state.pendingFlowClickRegionStepId &&
      !state.pendingFlowClickCoordStepId &&
      !state.pendingFlowSwipeStepId
    ) {
      return;
    }
    set({
      recordMode: 'off',
      recordActionMode: false,
      draft: null,
      pendingFlowRecStepId: null,
      pendingFlowRecSlot: null,
      pendingPolicyRec: null,
      pendingFlowClickRegionStepId: null,
      pendingFlowClickCoordStepId: null,
      pendingFlowSwipeStepId: null,
    });
  },

  };
}
