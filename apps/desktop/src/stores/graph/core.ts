/**
 * graph store 的核心：**状态形状 + 图数据读写 + 发布/快照小工具**。
 *
 * 拆文件后依赖方向：
 *   graph.store.ts（门面/动作） → graph/core.ts（本文件）
 *   graph/live.ts              → core（DeviceLive / GraphData）
 *   graph/persistence.ts       → core（保存队列/脏标记/撤销）
 * 三者都不 import `graph.store.ts`，保证没有模块环。
 */
import { coerceStr } from '@/lib/coerce';
import { getActiveWorkflowRoot } from '@/lib/workflow/workflow-active-root';
import { toGraphData } from '@/lib/flow/graph-adapter';
import {
  applyPositions,
  loadStoredPositions,
  preservePositions,
} from '@/lib/flow/node-positions';
import { preloadTemplates } from '@/stores/template.store';
import { graphSave, type GraphPayload } from '@/lib/rpc';
import { migrateFlowSteps } from '@/lib/flow/flow-structure';
import { sanitizeCondParamsForSave } from '@/lib/flow/flow-cond-params';
import type { FlowSourceHandleId } from '@/lib/flow/flow-step-ports';
import type { PaletteModule } from '@/lib/flow/flow-step-meta';
import type { FlowHistoryEntry } from '@/lib/flow/flow-history';
import type { FlowStep, GraphData } from '@/types';

/** 某台设备上「实时识别 + 运行指针」，不写入工作流磁盘内容 */
export interface DeviceLive {
  readonly node: string | null;
  readonly pending: string | null;
  readonly detections: ReadonlyArray<{ label: string; score: number; state: string }>;
  readonly activeStepIds?: readonly string[];
}

export interface WorkflowSnapshot {
  readonly graph: GraphData;
  readonly raw?: GraphPayload;
}

export interface GraphState {
  /** 工作流结构（`graphs[WORKFLOW_SCOPE]`）；设备 key 只在有 live 时出现 */
  readonly graphs: Readonly<Record<string, GraphData>>;
  readonly raws: Readonly<Record<string, GraphPayload>>;
  readonly workflowSnapshots: Readonly<Record<string, WorkflowSnapshot>>;
  readonly liveByDevice: Readonly<Record<string, DeviceLive>>;
  readonly selectedNodeId: string | null;
  readonly selectedNodeIds: readonly string[];
  readonly ensure: (deviceId: string) => void;
  readonly refresh: (deviceId?: string) => Promise<void>;
  /** 换工作流 / 热重载后清掉各设备的运行态缓存（结构由下一次 load 写入） */
  readonly clearDeviceLive: () => void;
  readonly updateRecognizerThreshold: (deviceId: string, label: string, threshold: number) => void;
  /** 兼容引擎仍可能带回 nodes 时的本地摆位（步骤链用 `node-positions` 的 step 键） */
  readonly moveNode: (deviceId: string, nodeId: string, x: number, y: number) => void;
  readonly selectNode: (nodeId: string | null) => void;
  readonly focusNodeRequest: { readonly nodeId: string; readonly seq: number } | null;
  readonly focusNode: (nodeId: string) => void;
  readonly setNodeSelection: (nodeIds: readonly string[], primaryId?: string | null) => void;
  readonly setGraph: (
    deviceId: string,
    graph: GraphData,
    raw?: GraphPayload,
    options?: {
      resetPositions?: boolean;
      /** 默认 true；设备连接/切设备传 false，只更新该设备 live，不覆盖 flow.steps */
      applyStructure?: boolean;
      /** 录模板/改名等：本地步骤链更长时不被引擎旧图覆盖 */
      preferLocalFlowIfLonger?: boolean;
      /** 改名后：把本地 flow.steps.params.rec 里引用的旧 label 一起改掉（引擎回包可能带短链） */
      renamedRecognizer?: { from: string; to: string };
    },
  ) => void;
  readonly setVariables: (
    deviceId: string,
    variables: Record<string, { type?: string; value?: string | number | boolean }>,
  ) => Promise<void>;
  /** 更新工作流全局默认配置（写入清单 `workflow.json` 的 defaults） */
  readonly patchDefaults: (patch: Record<string, unknown>) => Promise<void>;
  readonly updateLive: (
    deviceId: string,
    live: {
      node: string | null;
      pending: string | null;
      detections: ReadonlyArray<{ label: string; score: number; state: string }>;
      activeStepIds?: readonly string[];
    },
  ) => void;
  /** 步骤链（Automa）：整链保存 */
  /** 把当前画布步骤链写入工作流（流程 = graph.json）并让已连接设备热重载（运行前必须一致） */
  readonly flushWorkflowToEngine: (options?: { force?: boolean }) => Promise<void>;
  /** 整链保存：画布**先**更新（乐观），磁盘按顺序合并写入；只有最新一次的回包才会覆盖画布 */
  readonly saveFlowSteps: (
    steps: readonly FlowStep[],
    options?: { readonly recordHistory?: boolean },
  ) => Promise<void>;
  /** 流程图撤销栈（当前工作流）；切工作流会清空 */
  readonly flowUndo: readonly FlowHistoryEntry[];
  readonly flowRedo: readonly FlowHistoryEntry[];
  readonly flowHistoryRoot: string;
  readonly undoFlow: () => Promise<boolean>;
  readonly redoFlow: () => Promise<boolean>;
  /** 追加到链尾（未接入段，需要连线才会执行） */
  readonly appendFlowModule: (
    module: PaletteModule,
    options?: { position?: { x: number; y: number } },
  ) => Promise<string | null>;
  /** 新模块接在某模块的某个出口后面（拖到输出口 / 模块身上松手、右键插入） */
  readonly insertFlowModuleAfter: (
    afterStepId: string,
    module: PaletteModule,
    options?: { handle?: FlowSourceHandleId },
  ) => Promise<string | null>;
  /** 新模块插到某模块之前（拖到输入口松手） */
  readonly insertFlowModuleBefore: (beforeStepId: string, module: PaletteModule) => Promise<string | null>;
  readonly updateFlowStep: (
    stepId: string,
    patch: { type?: string; params?: Record<string, unknown>; disabled?: boolean },
  ) => Promise<void>;
  readonly removeFlowStep: (stepId: string) => Promise<void>;
  readonly removeFlowSteps: (stepIds: readonly string[]) => Promise<void>;
  readonly removeFlowStepKeepingGap: (stepId: string) => Promise<void>;
  readonly updateRecognizerEnabled: (deviceId: string, label: string, enabled: boolean) => void;
  /** 切换搜索范围（region = 只在 roi 里找；full = 整帧找） */
  readonly updateRecognizerSearch: (deviceId: string, label: string, search: 'region' | 'full') => void;
  /** 多选连续模块外包 loop/loopend（M2 套循环） */
  readonly wrapFlowSelectionInLoop: (count?: number) => Promise<string | null>;
  /** 出口 → 入口连线；成功返回 null，被拒绝返回原因（同时写进 `flowNotice`） */
  readonly connectFlowSteps: (
    sourceId: string,
    targetId: string,
    sourceHandle?: string | null,
    targetHandle?: string | null,
  ) => Promise<string | null>;
  /** 断开画布上的一条推导连线；成功返回 null，被拒绝返回原因 */
  readonly disconnectFlowEdge: (
    sourceId: string,
    targetId: string,
    sourceHandle?: string | null,
    targetHandle?: string | null,
  ) => Promise<string | null>;
  readonly moveFlowStepAfter: (
    stepId: string,
    afterStepId: string,
    options?: { readonly handle?: FlowSourceHandleId },
  ) => Promise<void>;
  readonly reorderFlowStepBefore: (stepId: string, beforeStepId: string) => Promise<void>;
  /** 画布上的一次性提示（连线被拒、保存失败…） */
  readonly flowNotice: { readonly id: number; readonly text: string } | null;
  readonly reportFlowNotice: (text: string) => void;
  readonly clearFlowNotice: (id?: number) => void;
  readonly cacheActiveWorkflowSnapshot: () => void;
  /** 没有当前工作流时清空画布与选中态，防止残留旧节点 */
  readonly clearWorkflowGraph: () => void;
  readonly removeWorkflowSnapshot: (root: string) => void;
  readonly renameWorkflowSnapshot: (fromRoot: string, toRoot: string) => void;
  readonly pruneWorkflowSnapshots: (keepRoots: readonly string[]) => void;
}

/** 项目级 graph 在 store 里的固定 key（与设备 id 无关） */
export const WORKFLOW_SCOPE = '__script__';
/** @deprecated 用 `WORKFLOW_SCOPE` */
export const SCRIPT_SCOPE = WORKFLOW_SCOPE;

export function graphForDevice(
  state: { graphs: Readonly<Record<string, GraphData>> },
  deviceId: string,
): GraphData | undefined {
  if (deviceId && state.graphs[deviceId]) {
    return state.graphs[deviceId];
  }
  return state.graphs[SCRIPT_SCOPE];
}

export function rawFor(
  state: { raws: Readonly<Record<string, GraphPayload>> },
  _deviceId: string,
): GraphPayload | undefined {
  return state.raws[SCRIPT_SCOPE];
}

export function normalizeSnapshotKey(value: string): string {
  return value
    .replace(/[\\/]+$/, '')
    .replace(/\\/g, '/')
    .toLowerCase();
}

/** 分屏侧栏：当前工作流走 live 图，其它标签用最近快照（引擎同时只加载一个目录）。 */
export function graphForWorkflowRoot(
  state: {
    graphs: Readonly<Record<string, GraphData>>;
    workflowSnapshots: Readonly<Record<string, WorkflowSnapshot>>;
  },
  workflowRoot: string,
  deviceId: string,
): GraphData | undefined {
  const active = getActiveWorkflowRoot();
  if (workflowRoot && active && normalizeSnapshotKey(workflowRoot) === normalizeSnapshotKey(active)) {
    return graphForDevice(state, deviceId);
  }
  const direct = state.workflowSnapshots[workflowRoot]?.graph;
  if (direct) {
    return direct;
  }
  const key = normalizeSnapshotKey(workflowRoot);
  for (const [k, snap] of Object.entries(state.workflowSnapshots)) {
    if (normalizeSnapshotKey(k) === key) {
      return snap.graph;
    }
  }
  return undefined;
}

export function sameSelection(
  state: { selectedNodeId: string | null; selectedNodeIds: readonly string[] },
  ids: readonly string[],
  primary: string | null,
): boolean {
  return (
    state.selectedNodeId === primary &&
    state.selectedNodeIds.length === ids.length &&
    state.selectedNodeIds.every((id, index) => id === ids[index])
  );
}

export function mergeWorkflowSnapshot(
  state: GraphState,
  partial: Pick<GraphState, 'graphs' | 'raws'>,
): Partial<GraphState> {
  const root = getActiveWorkflowRoot();
  if (!root) {
    return partial;
  }
  const script = partial.graphs[SCRIPT_SCOPE];
  if (!script) {
    return partial;
  }
  const raw = partial.raws[SCRIPT_SCOPE];
  return {
    ...partial,
    workflowSnapshots: {
      ...state.workflowSnapshots,
      [root]: { graph: script, ...(raw ? { raw } : {}) },
    },
  };
}

/**
 * 旧图没有 flow 时写入的默认触发块（打开即落盘，不再保留 nodes/edges 编辑）。
 *
 * - 触发方式必须是 `manual`：写 `schedule`（曾经是 `at: '09:00'`）等于"用户只是打开了一次旧图，
 *   就给它装了一个每天 9 点自动跑的定时任务"——引擎的 `_arm_auto_trigger` 会真的执行；
 * - **只对流程类型做**：行为树 / Jev 工作流没有流程内容，不能替它们造一份 `graph.json`
 *   （类型从合并文档的 `type` 读；老引擎没有 type 时按流程处理，兼容旧行为）。
 */
export const DEFAULT_WORKFLOW_FLOW: GraphPayload['flow'] = {
  steps: [{ id: 'trigger', type: 'manual', params: {} }],
};

export async function ensureFlowPayload(raw: GraphPayload): Promise<GraphPayload> {
  if (raw.type !== undefined && raw.type !== 'flow') {
    // 行为树 / Jev：清单 + 各自内容文件就够了，不要生成 graph.json
    return raw;
  }
  if (raw.flow !== undefined) {
    const nodes = raw.nodes ?? [];
    const edges = raw.edges ?? [];
    if (nodes.length > 0 || edges.length > 0) {
      return graphSave({ ...raw, nodes: [], edges: [] });
    }
    return raw;
  }
  return graphSave({
    ...raw,
    nodes: [],
    edges: [],
    flow: DEFAULT_WORKFLOW_FLOW,
  });
}

export function flowStepsFromRaw(raw: GraphPayload | undefined): FlowStep[] {
  if (!raw?.flow?.steps) {
    return [];
  }
  return raw.flow.steps.map((item) => {
    const step = item;
    return {
      id: coerceStr(step.id),
      type: coerceStr(step.type),
      params:
        typeof step.params === 'object' && step.params !== null
          ? (step.params as Record<string, unknown>)
          : {},
      disabled: step.disabled === true,
    };
  });
}

/** 画布真源优先：避免 raw 被引擎旧回包写短后，改一步就把整链存成只剩触发器 */
export function flowStepsInStore(state: GraphState): FlowStep[] {
  const fromScript = scriptGraph(state)?.flow?.steps ?? [];
  const fromRaw = flowStepsFromRaw(rawFor(state, SCRIPT_SCOPE));
  const steps = fromScript.length >= fromRaw.length ? fromScript : fromRaw;
  return [...steps];
}

/** 引擎回包（录模板/改名）可能只带了磁盘上的短链，保留内存里更长的 flow */
export function mergeIncomingPayloadWithLocalFlow(
  incoming: GraphPayload,
  state: GraphState,
): GraphPayload {
  const localSteps = flowStepsInStore(state);
  const incomingSteps = flowStepsFromRaw(incoming);
  if (localSteps.length <= incomingSteps.length) {
    return incoming;
  }
  return {
    ...incoming,
    flow: flowStepsToPayload(localSteps),
  };
}

export function flowStepsToPayload(steps: readonly FlowStep[]): GraphPayload['flow'] {
  return {
    steps: migrateFlowSteps(steps).map((step) => {
      const params =
        step.type === 'cond' && step.params ? sanitizeCondParamsForSave(step.params) : step.params;
      return {
        id: step.id,
        type: step.type,
        ...(params && Object.keys(params).length > 0 ? { params } : {}),
        ...(step.disabled ? { disabled: true } : {}),
      };
    }),
  };
}

export function scriptGraph(state: GraphState): GraphData | undefined {
  return state.graphs[SCRIPT_SCOPE];
}

export function placed(payload: GraphPayload, previousScript: GraphData | undefined): GraphData {
  const mapped = toGraphData(SCRIPT_SCOPE, payload, undefined);
  preloadTemplates(mapped.recognizers.map((item) => item.label));
  const withStored = applyPositions(mapped, loadStoredPositions());
  return preservePositions(withStored, previousScript);
}
