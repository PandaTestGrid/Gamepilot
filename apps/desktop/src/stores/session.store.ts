/**
 * 会话 store：与引擎的真实运行时对接（第 2~6 块）。
 *
 * 这里是"引擎 → 界面"的唯一入口：
 *   engine.frame  → 每帧画面（data URL）+ 当帧识别结果 + 节点状态
 *   engine.event  → 状态机事件（写进 event store，事件栏展示）
 *   device.*      → 连接阶段/失败/断开
 *
 * 约定：**引擎是唯一真源**。本地 store 只做展示态缓存，不反向假设引擎状态。
 *
 * 文件职责收窄成"store 门面 + 展示态 + 连接/手动控制"；细节拆到：
 *   - `session/transport.ts`     拉帧 / 推流策略 / 解码探针 / 断线重连
 *   - `session/engine-events.ts` 引擎通知分发（init）
 *   - `session/run-control.ts`   运行命令世代 / revision 栅栏 / 起停 / 断点
 *   - `session/recognizers.ts`   识别器 CRUD
 *   - `session/workflows.ts`     工作流录制 / 切换 / 回显
 *   - `session/types.ts`         类型；`session/access.ts` 供其它 store 反查会话
 *
 * 公开导出（`useSessionStore` / `FrameState` / `withDeviceSession` / `recoverDisconnectedSession`）
 * 与 import 路径保持不变。
 */
import { create } from 'zustand';

import { queueManualInput } from '@/lib/input/manual-input';
import {
  connectDevice,
  deviceKey,
  deviceSwipe,
  deviceTap,
  deviceTouch,
  devLog,
  disconnectDevice,
  fetchFrameDataUrl,
} from '@/lib/rpc';
import { PREVIEW_FPS } from '@/lib/device/stream-policy';
import { workflowRootInList } from '@/lib/workflow/workflow-root';
import { connectedDevices, useDeviceStore } from '@/stores/device.store';
import { useEventStore } from '@/stores/event.store';
import { useUiStore } from '@/stores/ui.store';

import { registerSessionHandle } from './session/access';
import {
  createSessionInit,
} from './session/engine-events';
import { discardPendingEngineEvents } from './session/event-buffer';
import { applyWorkflowGraph } from './session/graph-sync';
import {
  addYoloExampleAction,
  createYoloRecognizerAction,
  recordAction,
  removeRecognizerAction,
  renameRecognizerAction,
  resetRecognizerControlState,
  setRecognizerEnabledAction,
  setRecognizerSearchAction,
  setThresholdAction,
  updateYoloRecognizerAction,
} from './session/recognizers';
import {
  clearRunStateForDevice,
  refreshRunStatus,
  resetRunControlState,
  resumeRunAction,
  setStepBreakpointAction,
  startRunAction,
  stepRunAction,
  stopRunAction,
} from './session/run-control';
import {
  applyStreamPolicy,
  forgetDeviceTransport,
  recoverDisconnectedSession,
  resetTransportState,
  withDeviceSession,
} from './session/transport';
import type { FrameState, SessionState } from './session/types';
import {
  recordStepAction,
  refreshCurrentWorkflowAction,
  switchWorkflowAction,
  syncCurrentWorkflowAction,
} from './session/workflows';

export type { FrameState };
export { recoverDisconnectedSession, withDeviceSession };

/** 嵌套的切目录（Tab + 工作区）共用一个计数，谁先结束都不能提前摘掉转圈。 */
let workflowSwitchDepth = 0;

export const useSessionStore = create<SessionState>()((set, get) => ({
  frames: {},
  running: {},
  runningStartStep: {},
  runningWorkflowRoots: {},
  loopProgress: {},
  paused: {},
  breakpoints: {},
  ready: {},
  links: {},
  currentWorkflow: null,
  switchingWorkflow: false,
  switchingWorkflowRoot: '',
  holdRunningDuringSwitch: false,
  connectingPhase: {},
  error: null,

  enterWorkflowSwitch: (root) => {
    workflowSwitchDepth += 1;
    const target = (root || '').trim();
    const currentRoot = get().currentWorkflow?.root ?? '';
    const liveLists = Object.values(get().runningWorkflowRoots);
    const isLive = (value: string): boolean =>
      Boolean(value) && liveLists.some((roots) => workflowRootInList(roots, value));
    const hold = isLive(target) || isLive(currentRoot) || get().holdRunningDuringSwitch;
    set({
      switchingWorkflow: true,
      holdRunningDuringSwitch: hold,
      switchingWorkflowRoot: root || get().switchingWorkflowRoot,
    });
  },

  leaveWorkflowSwitch: () => {
    workflowSwitchDepth = Math.max(0, workflowSwitchDepth - 1);
    if (
      workflowSwitchDepth === 0 &&
      (get().switchingWorkflow || get().holdRunningDuringSwitch || get().switchingWorkflowRoot)
    ) {
      set({ switchingWorkflow: false, holdRunningDuringSwitch: false, switchingWorkflowRoot: '' });
    }
  },

  init: createSessionInit(set, get),

  connect: async (deviceId, uri) => {
    set({ error: null });
    const previousActiveId = useDeviceStore.getState().activeId;
    useDeviceStore.getState().connect(deviceId);
    // 连接的设备必须同时成为"活动设备"：否则画面栏渲染的还是原来那台（多半没连上），
    // 用户点了连接、设备也连上了，画面栏却一直是空态——"看不到画面"就是这么来的
    useDeviceStore.getState().setActive(deviceId);
    try {
      const result = await connectDevice(uri);
      // 引擎回传人类可读的名字与类型（iOS 型号 / macOS 窗口标题），界面直接用它显示
      useDeviceStore
        .getState()
        .markConnectedWith(
          result.deviceId,
          result.resolution,
          uri,
          result.name,
          result.kind,
          result.capabilities,
        );
      // 用户在连接等待期间可能已切到别的窗口：迟到的结果不能把画面又抢回去。
      if (useDeviceStore.getState().activeId === deviceId) {
        useDeviceStore.getState().setActive(result.deviceId);
      }
      set((current) => ({
        links: {
          ...current.links,
          [result.deviceId]: {
            channel: result.channel,
            note: result.linkNote,
            ...(result.capturePaused ? { capturePaused: true } : {}),
          },
        },
      }));
      applyWorkflowGraph(result.deviceId, result.graph, get().frames[result.deviceId], {
        applyStructure: false,
      });
      set((current) => ({ ready: { ...current.ready, [result.deviceId]: true } }));
      // 连接即要画面：引擎默认不推帧（避免灌满控制通道），
      // 独立窗口随后由 App 的推流策略接着管（主窗口隐藏时，windowed 设备也不能被掐成 0）
      applyStreamPolicy(result.deviceId, PREVIEW_FPS);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ error: message });
      const previous = useDeviceStore.getState().devices.find((device) => device.id === deviceId);
      useDeviceStore.getState().failConnect(deviceId, message);
      // 新窗口连不上时继续显示之前的画面；失败原因留在错误条与该窗口的标题中。
      if (previousActiveId && useDeviceStore.getState().activeId === deviceId) {
        useDeviceStore.getState().setActive(previousActiveId);
      }
      if (previous?.status !== 'failed' || previous.error !== message) {
        useEventStore.getState().append(deviceId, 'error', { message });
      }
      return false;
    }
  },

  disconnect: async (deviceId) => {
    try {
      await disconnectDevice(deviceId);
    } catch (error) {
      // 引擎侧已经断开时不算错误；同时终止本地运行态，避免残留“运行中”。
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('设备未连接')) clearRunStateForDevice(deviceId);
      else set({ error: message });
    }
    clearRunStateForDevice(deviceId);
    forgetDeviceTransport(deviceId);
    useDeviceStore.getState().disconnect(deviceId);
    set((current) => ({ ready: { ...current.ready, [deviceId]: false } }));
  },

  startRun: (deviceId, stepId) => startRunAction(set, get, deviceId, stepId),
  stopRun: (deviceId, workflowRoot) => stopRunAction(set, get, deviceId, workflowRoot),
  resumeRun: (deviceId) => resumeRunAction(set, get, deviceId),
  stepRun: (deviceId) => stepRunAction(set, get, deviceId),
  setStepBreakpoint: (deviceId, stepId, enabled) =>
    setStepBreakpointAction(set, get, deviceId, stepId, enabled),

  record: (deviceId, draft) => recordAction(set, get, deviceId, draft),
  updateYoloRecognizer: (deviceId, label, spec, newLabel) =>
    updateYoloRecognizerAction(set, get, deviceId, label, spec, newLabel),
  addYoloExample: (deviceId, label, rect) => addYoloExampleAction(set, get, deviceId, label, rect),
  createYoloRecognizer: (deviceId, label, spec) =>
    createYoloRecognizerAction(set, get, deviceId, label, spec),
  setRecognizerEnabled: (deviceId, label, enabled) =>
    setRecognizerEnabledAction(set, get, deviceId, label, enabled),
  setThreshold: (deviceId, label, threshold) => setThresholdAction(set, get, deviceId, label, threshold),
  setRecognizerSearch: (deviceId, label, search) =>
    setRecognizerSearchAction(set, get, deviceId, label, search),
  renameRecognizer: (deviceId, label, to) => renameRecognizerAction(set, get, deviceId, label, to),
  removeRecognizer: (deviceId, label) => removeRecognizerAction(set, get, deviceId, label),

  isReady: (deviceId) => Boolean(get().ready[deviceId]),

  adoptLiveDevices: (onlyDeviceId) => {
    // 引擎的会话还活着就是连着（界面重载/重启后前端状态是空的，但帧照推）
    const live = connectedDevices(useDeviceStore.getState().devices).filter(
      (device) => !onlyDeviceId || device.id === onlyDeviceId,
    );
    if (live.length === 0) {
      return;
    }
    set((current) => {
      const ready = { ...current.ready };
      for (const device of live) {
        ready[device.id] = true;
      }
      return { ready };
    });
    for (const device of live) {
      void refreshRunStatus(device.id);
      applyStreamPolicy(device.id, PREVIEW_FPS); // 连接即要画面（同 connect）
    }
  },

  clearError: () => set({ error: null }),

  resetForEngineRestart: () => {
    discardPendingEngineEvents();
    resetRecognizerControlState();
    resetRunControlState();
    resetTransportState();
    workflowSwitchDepth = 0;
    set({
      ready: {},
      frames: {},
      links: {},
      running: {},
      runningWorkflowRoots: {},
      loopProgress: {},
      connectingPhase: {},
      error: null,
      switchingWorkflow: false,
      switchingWorkflowRoot: '',
      holdRunningDuringSwitch: false,
    });
  },

  setStreamPolicy: (deviceId, fps, pollFps, preview) =>
    applyStreamPolicy(deviceId, fps, pollFps, preview),

  recordStep: (deviceId, action) => recordStepAction(set, get, deviceId, action),
  refreshCurrentWorkflow: () => refreshCurrentWorkflowAction(set, get),
  switchWorkflow: (dir) => switchWorkflowAction(set, get, dir),
  syncCurrentWorkflow: () => syncCurrentWorkflowAction(set, get),

  touch: (deviceId, phase, x, y) => {
    if (!get().ready[deviceId]) {
      if (phase === 'down') {
        set({ error: '设备未连接：先在设备面板连接一台，再操作画面' });
      }
      return Promise.resolve(false);
    }
    return queueManualInput(
      deviceId,
      phase,
      () => withDeviceSession(deviceId, () => deviceTouch(deviceId, phase, x, y)),
      (error: unknown) => {
        if (phase !== 'move') {
          set({ error: `触控失败: ${error instanceof Error ? error.message : String(error)}` });
        }
      },
    );
  },

  tap: async (deviceId, x, y) => {
    if (!get().ready[deviceId]) {
      set({ error: '设备未连接：先在设备面板连接一台，再操作画面' });
      return;
    }
    try {
      await withDeviceSession(deviceId, () => deviceTap(deviceId, x, y));
    } catch (error) {
      set({ error: `点击失败: ${error instanceof Error ? error.message : String(error)}` });
    }
  },

  swipe: async (deviceId, x1, y1, x2, y2, durationMs) => {
    if (!get().ready[deviceId]) {
      set({ error: '设备未连接：先在设备面板连接一台，再操作画面' });
      return;
    }
    try {
      await withDeviceSession(deviceId, () => deviceSwipe(deviceId, x1, y1, x2, y2, durationMs));
    } catch (error) {
      set({ error: `滑动失败: ${error instanceof Error ? error.message : String(error)}` });
    }
  },

  pressKey: async (deviceId, key) => {
    if (!get().ready[deviceId]) {
      set({ error: '设备未连接：先在设备面板连接一台，再操作画面' });
      return;
    }
    try {
      await withDeviceSession(deviceId, () => deviceKey(deviceId, key));
      if (useUiStore.getState().recordActionMode)
        await get().recordStep(deviceId, { type: 'key', value: key });
    } catch (error) {
      set({ error: `按键失败: ${error instanceof Error ? error.message : String(error)}` });
    }
  },

  recoverImage: async (deviceId) => {
    devLog(`画面栏: blob 加载失败，改用 base64 兜底 (${deviceId})`);
    try {
      const dataUrl = await fetchFrameDataUrl(deviceId);
      if (!dataUrl) {
        set({ error: '画面渲染失败，且兜底数据为空（引擎可能已断开）' });
        return;
      }
      set((current) => {
        const previous = current.frames[deviceId];
        return {
          frames: {
            ...current.frames,
            [deviceId]: { ...previous, imageUrl: dataUrl } as FrameState,
          },
        };
      });
    } catch (error) {
      set({ error: `画面渲染失败: ${error instanceof Error ? error.message : String(error)}` });
    }
  },
}));

// 其它 store（ui/device/ocr/graph/library/engine）通过这个叶子反查会话，避免模块环。
registerSessionHandle({
  getState: useSessionStore.getState,
  setState: useSessionStore.setState,
  withDeviceSession,
});
