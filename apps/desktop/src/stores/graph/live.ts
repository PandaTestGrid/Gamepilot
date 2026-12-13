/**
 * 设备 live 叠加与视图发布：把「工作流结构 + 每台设备的实时命中」合成为各设备的 GraphData。
 *
 * 关键约束：**必须保持对象身份**（画布/画面每帧都会 updateLive，重建所有对象会让 memo 失效、
 * 投屏把画布卡死）。所以没变化的识别器复用对象，全都没变就连 recognizers 数组也不换；
 * 节点/pending/活跃步骤都没变时直接返回原 GraphData。
 */
import type { FlowStep, GraphData, RecognizerView } from '@/types';
import type { GraphPayload } from '@/lib/rpc';

import {
  flowStepsToPayload,
  rawFor,
  SCRIPT_SCOPE,
  scriptGraph,
  type DeviceLive,
  type GraphState,
} from './core';

/** 两份 step id 列表是否逐项相同（顺序敏感；undefined 与空数组算不同，避免丢字段） */
function sameStepIds(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

export function liveUnchanged(prev: DeviceLive | undefined, live: DeviceLive): boolean {
  if (!prev) {
    return false;
  }
  if (prev.node !== live.node || prev.pending !== live.pending) {
    return false;
  }
  // 活跃步骤只看集合，不看引擎回包里的顺序：同一组步骤换个顺序没有语义变化
  if (!sameStepIds(prev.activeStepIds, live.activeStepIds)) {
    return false;
  }
  if (prev.detections.length !== live.detections.length) {
    return false;
  }
  const prevHits = new Map(prev.detections.map((item) => [item.label, item] as const));
  for (const hit of live.detections) {
    const before = prevHits.get(hit.label);
    if (!before || before.state !== hit.state) {
      return false;
    }
    if (Math.round(before.score * 1000) !== Math.round(hit.score * 1000)) {
      return false;
    }
  }
  return true;
}

/** live 层里这台设备当前高亮的步骤；旧引擎没有 activeStepIds 时退化成当前节点 */
function activeStepIdsOf(live: DeviceLive): readonly string[] {
  if (live.activeStepIds !== undefined) {
    return live.activeStepIds;
  }
  return live.node ? [live.node] : [];
}

/**
 * 把某台设备的 live 叠到结构图上（保持对象身份，见文件头注释）。
 */
export function applyLiveToGraph(base: GraphData, live: DeviceLive | undefined): GraphData {
  if (!live) {
    return base;
  }
  const hits = new Map(live.detections.map((item) => [item.label, item] as const));
  let recognizersChanged = false;
  const recognizers = base.recognizers.map((item) => {
    // 停用的识别器忽略命中：界面不能继续显示旧分数（引擎已不再投票）
    const hit = item.enabled === false ? undefined : hits.get(item.label);
    const score = hit ? hit.score : 0;
    const state = hit ? (hit.state as RecognizerView['state']) : ('idle' as const);
    if (item.score === score && item.state === state) {
      return item;
    }
    recognizersChanged = true;
    return { ...item, score, state };
  });
  const activeStepIds = activeStepIdsOf(live);
  const liveChanged = !sameStepIds(base.live?.activeStepIds, activeStepIds);
  const activeNodeId = live.node ?? base.activeNodeId;
  const pendingNodeId = live.pending;
  if (
    !recognizersChanged &&
    !liveChanged &&
    activeNodeId === base.activeNodeId &&
    pendingNodeId === base.pendingNodeId
  ) {
    return base;
  }
  return {
    ...base,
    recognizers: recognizersChanged ? recognizers : base.recognizers,
    activeNodeId,
    pendingNodeId,
    ...(liveChanged ? { live: { activeStepIds } } : {}),
  };
}

/** 用工作流结构重建所有设备视图（结构编辑：阈值/搜索范围/改名后调用）。 */
export function rebuildDeviceViews(
  script: GraphData,
  liveByDevice: Readonly<Record<string, DeviceLive>>,
): Readonly<Record<string, GraphData>> {
  const graphs: Record<string, GraphData> = { [SCRIPT_SCOPE]: script };
  for (const [deviceId, live] of Object.entries(liveByDevice)) {
    graphs[deviceId] = applyLiveToGraph(script, live);
  }
  return graphs;
}

/** 发布一份新结构：重建所有设备视图 + 可选地替换 raw。 */
export function publishScript(
  state: GraphState,
  script: GraphData,
  raw?: GraphPayload,
): Pick<GraphState, 'graphs' | 'raws'> {
  const graphs = rebuildDeviceViews(script, state.liveByDevice);
  const raws = raw ? { ...state.raws, [SCRIPT_SCOPE]: raw } : state.raws;
  return { graphs, raws };
}

/** 按当前结构编辑一下再发布（返回 null = 还没有结构）。 */
export function patchScript(
  state: GraphState,
  updater: (script: GraphData) => GraphData,
  raw?: GraphPayload,
): Pick<GraphState, 'graphs' | 'raws'> | null {
  const current = scriptGraph(state);
  if (!current) {
    return null;
  }
  return publishScript(state, updater(current), raw);
}

/** 只改步骤链的发布（画布先更新，磁盘随后合并写入）。 */
export function publishFlowDraft(
  state: GraphState,
  steps: readonly FlowStep[],
): Pick<GraphState, 'graphs' | 'raws'> | null {
  const raw = rawFor(state, SCRIPT_SCOPE);
  const script = scriptGraph(state);
  if (!script) {
    return null;
  }
  const flowPayload = flowStepsToPayload(steps);
  const nextScript: GraphData = {
    ...script,
    flow: { steps: [...steps] },
  };
  const nextRaw = raw ? { ...raw, flow: flowPayload } : undefined;
  return publishScript(state, nextScript, nextRaw);
}
