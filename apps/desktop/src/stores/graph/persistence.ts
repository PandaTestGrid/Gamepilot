/**
 * graph 的持久化层：保存队列 / 脏标记 / 撤销栈 / 节点摆位节流落盘。
 *
 * 依赖方向：graph.store.ts → 本文件 → graph/core.ts（与 graph/live.ts 的发布函数）；
 * 本文件不 import graph.store.ts。
 *
 * 保存队列语义：连续操作（敲数字、连着拖线）只写最新那一份；回包晚到不会覆盖更新的画布。
 */
import { captureFlowHistory, FLOW_HISTORY_LIMIT, flowStepsEqual } from '@/lib/flow/flow-history';
import { migrateFlowSteps } from '@/lib/flow/flow-structure';
import { FLOW_EDIT_LOCKED_HINT, isWorkflowLive } from '@/lib/flow/flow-edit-lock';
import { loadStoredPositions, storePositions, storeStepPositions } from '@/lib/flow/node-positions';
import { devLog, graphSave, type GraphPayload } from '@/lib/rpc';
import { getActiveWorkflowRoot } from '@/lib/workflow/workflow-active-root';
import { sessionHandleOrNull } from '@/stores/session/access';
import type { FlowStep, GraphData } from '@/types';

import {
  flowStepsInStore,
  flowStepsToPayload,
  mergeWorkflowSnapshot,
  normalizeSnapshotKey,
  placed,
  rawFor,
  SCRIPT_SCOPE,
  scriptGraph,
  type GraphState,
} from './core';
import { publishFlowDraft, publishScript } from './live';

/** 画布上有尚未成功写入工作流内容的步骤链改动（运行前据此决定要不要 flush） */
let flowDirty = false;

let writeTimer: number | undefined;

/** 画布操作后节流写一次节点摆位（不是工作流磁盘内容，纯 UI 私有数据）。 */
export function remember(graph: GraphData): void {
  if (writeTimer !== undefined) {
    window.clearTimeout(writeTimer);
  }
  writeTimer = window.setTimeout(() => {
    writeTimer = undefined;
    storePositions(graph);
  }, 250);
}

let pendingFlowSteps: FlowStep[] | null = null;
let pendingFlowRoot = '';
let saving: Promise<void> | null = null;

type StoreSet = (updater: (state: GraphState) => Partial<GraphState>) => void;

export function currentWorkflowIsLive(): boolean {
  // 会话句柄是叶子模块（session.store 注册），不 import session.store —— 避免 graph ↔ session 模块环
  const session = sessionHandleOrNull()?.getState();
  return isWorkflowLive(session?.currentWorkflow?.root ?? '', session?.runningWorkflowRoots ?? {});
}

export function isFlowDirty(): boolean {
  return flowDirty;
}

/** 有在途保存就等它落地（否则会拿到半新不旧的结构）。 */
export function awaitPendingFlowSave(): Promise<void> {
  return saving ?? Promise.resolve();
}

function recordFlowHistory(set: StoreSet, get: () => GraphState, nextSteps: readonly FlowStep[]): void {
  const root = getActiveWorkflowRoot();
  const current = flowStepsInStore(get());
  if (flowStepsEqual(current, nextSteps)) {
    return;
  }
  const entry = captureFlowHistory(current, loadStoredPositions());
  set((state) => {
    const sameRoot = normalizeSnapshotKey(state.flowHistoryRoot) === normalizeSnapshotKey(root);
    const stacked = [...(sameRoot ? state.flowUndo : []), entry];
    return {
      flowHistoryRoot: root,
      flowUndo: stacked.length > FLOW_HISTORY_LIMIT ? stacked.slice(-FLOW_HISTORY_LIMIT) : stacked,
      flowRedo: [],
    };
  });
}

async function applyFlowHistory(
  set: StoreSet,
  get: () => GraphState,
  direction: 'undo' | 'redo',
): Promise<boolean> {
  const root = getActiveWorkflowRoot();
  const state = get();
  if (normalizeSnapshotKey(state.flowHistoryRoot) !== normalizeSnapshotKey(root)) {
    set(() => ({ flowUndo: [], flowRedo: [], flowHistoryRoot: root }));
    return false;
  }
  const from = direction === 'undo' ? state.flowUndo : state.flowRedo;
  if (from.length === 0) {
    return false;
  }
  const entry = from[from.length - 1];
  if (!entry) {
    return false;
  }
  const current = captureFlowHistory(flowStepsInStore(state), loadStoredPositions());
  set(() =>
    direction === 'undo'
      ? { flowUndo: from.slice(0, -1), flowRedo: [...state.flowRedo, current] }
      : { flowRedo: from.slice(0, -1), flowUndo: [...state.flowUndo, current] },
  );
  storeStepPositions({ ...entry.positions });
  await get().saveFlowSteps(entry.steps, { recordHistory: false });
  return true;
}

function drainFlowSaves(set: StoreSet, get: () => GraphState): Promise<void> {
  if (saving) {
    return saving;
  }
  saving = (async () => {
    while (pendingFlowSteps) {
      const steps = pendingFlowSteps;
      const targetRoot = pendingFlowRoot;
      pendingFlowSteps = null;
      // 如果排队期间用户已经切换或删除了工作流，丢弃旧工作流的待落盘草稿，防止写串目录
      if (targetRoot && normalizeSnapshotKey(getActiveWorkflowRoot()) !== normalizeSnapshotKey(targetRoot)) {
        flowDirty = false;
        continue;
      }
      const raw = rawFor(get(), SCRIPT_SCOPE);
      if (!raw) {
        continue;
      }
      const payload: GraphPayload = { ...raw, flow: flowStepsToPayload(steps) };
      try {
        const saved = await graphSave(payload);
        if (pendingFlowSteps) {
          continue; // 期间又有新操作：这份回包已经过时，直接写下一份
        }
        if (
          targetRoot &&
          normalizeSnapshotKey(getActiveWorkflowRoot()) !== normalizeSnapshotKey(targetRoot)
        ) {
          continue;
        }
        flowDirty = false;
        set((state) =>
          mergeWorkflowSnapshot(state, publishScript(state, placed(saved, scriptGraph(state)), saved)),
        );
      } catch (error) {
        devLog(`保存步骤链失败（画布已先更新，补全条件/循环配对后会再次尝试）: ${String(error)}`);
        get().reportFlowNotice(`保存失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  })().finally(() => {
    saving = null;
  });
  return saving;
}

/** 整链保存：画布先更新（乐观），磁盘按顺序合并写入；只有最新一次的回包才会覆盖画布。 */
export async function saveFlowStepsAction(
  set: StoreSet,
  get: () => GraphState,
  steps: readonly FlowStep[],
  options?: { readonly recordHistory?: boolean },
): Promise<void> {
  if (!rawFor(get(), SCRIPT_SCOPE)) {
    return;
  }
  if (currentWorkflowIsLive()) {
    get().reportFlowNotice(FLOW_EDIT_LOCKED_HINT);
    return;
  }
  const normalized = migrateFlowSteps(steps);
  if (options?.recordHistory !== false) {
    recordFlowHistory(set, get, normalized);
  }
  flowDirty = true;
  // 1) 画布先更新：用户看到的永远是最新操作的结果，不用等引擎往返
  set((state) => {
    const patch = publishFlowDraft(state, normalized);
    return patch ? mergeWorkflowSnapshot(state, patch) : state;
  });
  // 2) 磁盘合并写入（只写最新草稿），见 `drainFlowSaves`
  pendingFlowSteps = [...normalized];
  pendingFlowRoot = getActiveWorkflowRoot();
  await drainFlowSaves(set, get);
}

/** 把当前画布步骤链写入工作流内容（流程 = graph.json）并让已连接设备热重载（运行前必须一致）。 */
export async function flushWorkflowToEngineAction(
  set: StoreSet,
  get: () => GraphState,
  options?: { force?: boolean },
): Promise<void> {
  // 先等在途的保存落地：否则会拿到半新不旧的结构
  await awaitPendingFlowSave();
  // 已有设备在跑这份工作流：禁止 graph.save（会热重载丢掉执行指针，
  // 第二台设备开跑同一份脚本时也会被引擎当成「改图」拒绝）。
  if (currentWorkflowIsLive()) {
    return;
  }
  // 没有未落盘改动就不重存：重存会让引擎热重载，白白重置识别投票
  if (!flowDirty && !options?.force) {
    return;
  }
  const raw = rawFor(get(), SCRIPT_SCOPE);
  const script = scriptGraph(get());
  if (!raw || !script?.flow) {
    throw new Error('还没有可同步的工作流');
  }
  const payload = { ...raw, flow: flowStepsToPayload(script.flow.steps) };
  const saved = await graphSave(payload);
  flowDirty = false;
  set((state) =>
    mergeWorkflowSnapshot(state, publishScript(state, placed(saved, scriptGraph(state)), saved)),
  );
}

export function undoFlowAction(set: StoreSet, get: () => GraphState): Promise<boolean> {
  return applyFlowHistory(set, get, 'undo');
}

export function redoFlowAction(set: StoreSet, get: () => GraphState): Promise<boolean> {
  return applyFlowHistory(set, get, 'redo');
}

/** 换工作流 / 无工作流时清掉保存队列与脏标记（防止把旧图的草稿写到新目录）。 */
export function resetFlowPersistenceState(): void {
  if (writeTimer !== undefined) {
    window.clearTimeout(writeTimer);
    writeTimer = undefined;
  }
  pendingFlowSteps = null;
  pendingFlowRoot = '';
  flowDirty = false;
}
