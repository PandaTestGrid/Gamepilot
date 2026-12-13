/**
 * 工作流 store —— **项目一份结构（flow.steps），设备只叠运行态**。
 *
 * - 工作流的清单在 `workflow.json`、流程内容按类型落盘（流程 `graph.json`），与设备无关；
 * - 画布 / 画面栏读 `graphForDevice(activeId)`：结构来自当前工作流，分数与当前节点来自该设备的 live 层；
 * - 不再在每次 refresh / 改图时给每台设备复制一整份结构（切设备、切工作流时容易看到旧图或互相覆盖）。
 *
 * 拆分后的文件职责：
 *   - `graph/core.ts`        状态形状 + 图数据读写/快照工具
 *   - `graph/live.ts`        设备 live 合并 + 视图发布（保持对象身份）
 *   - `graph/persistence.ts` 保存队列 / 脏标记 / 撤销栈 / 节点摆位节流
 * 本文件保留 store 门面与图数据动作；公开导出与 import 路径不变。
 */
import { create } from 'zustand';

import { getActiveWorkflowRoot } from '@/lib/workflow/workflow-active-root';
import { toGraphData } from '@/lib/flow/graph-adapter';
import {
  applyPositions,
  clearStoredPositions,
  loadStoredPositions,
  preservePositions,
  storeStepPositions,
} from '@/lib/flow/node-positions';
import { devLog, graphGet, graphSave, type GraphPayload } from '@/lib/rpc';
import { normalizeDelayMs } from '@/lib/flow/flow-delay-params';
import {
  appendPaletteModule,
  insertPaletteModuleAfter as buildInsertPaletteModuleAfter,
  insertPaletteModuleBefore as buildInsertPaletteModuleBefore,
  storePositionsForInsertedSteps,
  type PaletteInsertOutcome,
} from '@/lib/flow/flow-palette-insert';
import { disconnectSteps } from '@/lib/flow/flow-disconnect';
import { structureFromCanvasLink, structureFromStepReorder } from '@/lib/flow/flow-mutations';
import { removeStepsFromChain } from '@/lib/flow/flow-structure';
import { resizeParallelBranches } from '@/lib/flow/flow-parallel-resize';
import { wrapSelectionInLoop } from '@/lib/flow/flow-wrap-loop';
import { FLOW_EDIT_LOCKED_HINT } from '@/lib/flow/flow-edit-lock';
import { preloadTemplates } from '@/stores/template.store';
import type { GraphData } from '@/types';

import {
  ensureFlowPayload,
  flowStepsInStore,
  mergeIncomingPayloadWithLocalFlow,
  mergeWorkflowSnapshot,
  normalizeSnapshotKey,
  placed,
  rawFor,
  sameSelection,
  SCRIPT_SCOPE,
  scriptGraph,
  type DeviceLive,
  type GraphState,
  type WorkflowSnapshot,
} from './graph/core';
import { applyLiveToGraph, liveUnchanged, patchScript, publishScript } from './graph/live';
import {
  currentWorkflowIsLive,
  flushWorkflowToEngineAction,
  remember,
  redoFlowAction,
  resetFlowPersistenceState,
  saveFlowStepsAction,
  undoFlowAction,
} from './graph/persistence';

// 公开导出保持原路径（`@/stores/graph.store`）零改动
export {
  DEFAULT_WORKFLOW_FLOW,
  graphForDevice,
  graphForWorkflowRoot,
  rawFor,
  SCRIPT_SCOPE,
  WORKFLOW_SCOPE,
} from './graph/core';

let flowNoticeSeq = 0;
let focusNodeSeq = 0;

export const useGraphStore = create<GraphState>()((set, get) => ({
  graphs: {},
  raws: {},
  workflowSnapshots: {},
  liveByDevice: {},
  selectedNodeId: null,
  selectedNodeIds: [],
  focusNodeRequest: null,
  flowUndo: [],
  flowRedo: [],
  flowHistoryRoot: '',

  cacheActiveWorkflowSnapshot: () => {
    const root = getActiveWorkflowRoot();
    if (!root) {
      return;
    }
    const state = get();
    const script = scriptGraph(state);
    if (!script) {
      return;
    }
    const raw = state.raws[SCRIPT_SCOPE];
    set({
      workflowSnapshots: {
        ...state.workflowSnapshots,
        [root]: { graph: script, ...(raw ? { raw } : {}) },
      },
    });
  },

  clearWorkflowGraph: () => {
    resetFlowPersistenceState();
    set({
      graphs: {},
      raws: {},
      selectedNodeId: null,
      selectedNodeIds: [],
      flowUndo: [],
      flowRedo: [],
      flowHistoryRoot: '',
    });
  },

  removeWorkflowSnapshot: (root) =>
    set((state) => {
      if (!root) {
        return state;
      }
      const target = normalizeSnapshotKey(root);
      const next: Record<string, WorkflowSnapshot> = {};
      let changed = false;
      for (const [key, value] of Object.entries(state.workflowSnapshots)) {
        if (normalizeSnapshotKey(key) === target) {
          changed = true;
        } else {
          next[key] = value;
        }
      }
      return changed ? { workflowSnapshots: next } : state;
    }),

  renameWorkflowSnapshot: (fromRoot, toRoot) =>
    set((state) => {
      if (!fromRoot || !toRoot) {
        return state;
      }
      const fromKey = normalizeSnapshotKey(fromRoot);
      const next: Record<string, WorkflowSnapshot> = {};
      let moved: WorkflowSnapshot | undefined;
      for (const [key, value] of Object.entries(state.workflowSnapshots)) {
        if (normalizeSnapshotKey(key) === fromKey) {
          moved = value;
        } else {
          next[key] = value;
        }
      }
      if (!moved) {
        return state;
      }
      next[toRoot] = moved;
      return { workflowSnapshots: next };
    }),

  pruneWorkflowSnapshots: (keepRoots) =>
    set((state) => {
      const keep = new Set(keepRoots.filter(Boolean).map(normalizeSnapshotKey));
      if (keep.size === 0) {
        return Object.keys(state.workflowSnapshots).length === 0 ? state : { workflowSnapshots: {} };
      }
      const next: Record<string, WorkflowSnapshot> = {};
      let changed = false;
      for (const [key, value] of Object.entries(state.workflowSnapshots)) {
        if (keep.has(normalizeSnapshotKey(key))) {
          next[key] = value;
        } else {
          changed = true;
        }
      }
      return changed ? { workflowSnapshots: next } : state;
    }),

  clearDeviceLive: () =>
    set((state) => {
      const script = scriptGraph(state);
      if (!script) {
        return { liveByDevice: {} };
      }
      return { liveByDevice: {}, graphs: { [SCRIPT_SCOPE]: script } };
    }),

  refresh: async () => {
    try {
      const raw = await ensureFlowPayload(await graphGet());
      set((state) =>
        mergeWorkflowSnapshot(state, publishScript(state, placed(raw, scriptGraph(state)), raw)),
      );
    } catch (error) {
      devLog(`拉工作流失败: ${String(error)}`);
    }
  },

  ensure: () =>
    set((state) => {
      if (scriptGraph(state)) {
        return state;
      }
      const empty: GraphData = {
        deviceId: SCRIPT_SCOPE,
        nodes: [],
        edges: [],
        recognizers: [],
        variables: [],
        activeNodeId: null,
        pendingNodeId: null,
        flow: { steps: [] },
      };
      return mergeWorkflowSnapshot(state, publishScript(state, empty));
    }),

  updateRecognizerThreshold: (_deviceId, label, threshold) =>
    set((state) => {
      const currentRaw = rawFor(state, SCRIPT_SCOPE);
      const nextRaw =
        currentRaw && currentRaw.recognizers?.[label]
          ? {
              ...currentRaw,
              recognizers: {
                ...currentRaw.recognizers,
                [label]: { ...currentRaw.recognizers[label], threshold },
              },
            }
          : currentRaw;
      const next = patchScript(
        state,
        (script) => ({
          ...script,
          recognizers: script.recognizers.map((item) =>
            item.label === label ? { ...item, threshold } : item,
          ),
        }),
        nextRaw,
      );
      return next ? mergeWorkflowSnapshot(state, next) : state;
    }),

  moveNode: (_deviceId, nodeId, x, y) =>
    set((state) => {
      const script = scriptGraph(state);
      if (!script) {
        return state;
      }
      const nodes = script.nodes.map((item) => (item.id === nodeId ? { ...item, x, y } : item));
      const next = { ...script, nodes };
      remember(next);
      return mergeWorkflowSnapshot(state, publishScript(state, next));
    }),

  // 选中没变就别写 store：画布的选中监听和 store 互相回写，每次都换新数组会让它们无限互相触发
  selectNode: (nodeId) =>
    set((state) =>
      sameSelection(state, nodeId ? [nodeId] : [], nodeId)
        ? state
        : { selectedNodeId: nodeId, selectedNodeIds: nodeId ? [nodeId] : [] },
    ),

  focusNode: (nodeId) => {
    if (!nodeId) {
      return;
    }
    set({
      selectedNodeId: nodeId,
      selectedNodeIds: [nodeId],
      focusNodeRequest: { nodeId, seq: ++focusNodeSeq },
    });
  },

  setNodeSelection: (nodeIds, primaryId) =>
    set((state) => {
      const primary = primaryId !== undefined ? primaryId : (nodeIds[0] ?? null);
      return sameSelection(state, nodeIds, primary)
        ? state
        : { selectedNodeIds: nodeIds, selectedNodeId: primary };
    }),

  setGraph: (deviceId, graph, raw, options) => {
    preloadTemplates(graph.recognizers.map((item) => item.label));
    if (options?.resetPositions) {
      clearStoredPositions();
    }
    set((state) => {
      const existingScript = scriptGraph(state);
      // 默认写结构；设备连接/重连的调用点显式传 applyStructure: false（只叠 live）
      const applyStructure = options?.applyStructure ?? true;

      let script = graph;
      let rawForPublish: GraphPayload | undefined;

      if (raw && applyStructure) {
        const preferLocalFlow =
          options?.preferLocalFlowIfLonger ?? (Boolean(deviceId) && deviceId !== SCRIPT_SCOPE);
        const payload = preferLocalFlow ? mergeIncomingPayloadWithLocalFlow(raw, state) : raw;
        script = options?.resetPositions
          ? toGraphData(SCRIPT_SCOPE, payload, undefined)
          : placed(payload, existingScript);
        rawForPublish = payload;
      } else if (raw && !applyStructure) {
        // 设备连上/重连带回的 graph 与工作流磁盘内容同源，但内存里可能有未落盘步骤；
        // 只叠该设备的 live，不要用这份回包覆盖 flow.steps。
        script = existingScript ?? placed(raw, undefined);
        rawForPublish = existingScript ? undefined : raw;
      } else if (!options?.resetPositions) {
        const withStored = applyPositions(graph, loadStoredPositions());
        script = preservePositions(withStored, existingScript);
      }

      // 改名：引擎回包可能只带磁盘上的短链（本地未落盘的步骤引用不会跟着改），
      // 这里按 renamedRecognizer 把本地 flow.steps 里的 `params.rec` 一起换掉。
      const renamed = options?.renamedRecognizer;
      if (renamed) {
        const renameParams = (
          params: Readonly<Record<string, unknown>> | undefined,
        ): Readonly<Record<string, unknown>> | undefined =>
          params && params.rec === renamed.from ? { ...params, rec: renamed.to } : params;
        if (script.flow) {
          script = {
            ...script,
            flow: {
              steps: script.flow.steps.map((step) => {
                const params = renameParams(step.params);
                return params === step.params ? step : { ...step, params };
              }),
            },
          };
        }
        if (rawForPublish?.flow) {
          rawForPublish = {
            ...rawForPublish,
            flow: {
              steps: rawForPublish.flow.steps.map((step) => {
                const params = renameParams(
                  typeof step.params === 'object' && step.params !== null
                    ? (step.params as Readonly<Record<string, unknown>>)
                    : undefined,
                );
                return params === step.params ? step : { ...step, params };
              }),
            },
          };
        }
      }

      const liveByDevice = { ...state.liveByDevice };
      if (deviceId && deviceId !== SCRIPT_SCOPE) {
        liveByDevice[deviceId] = {
          node: graph.activeNodeId,
          pending: graph.pendingNodeId,
          detections: graph.recognizers.map((item) => ({
            label: item.label,
            score: item.score,
            state: item.state,
          })),
          // 设备连接/改名等回包带回来的高亮步骤也要保留；没有就按当前节点退化
          activeStepIds: graph.live?.activeStepIds ?? (graph.activeNodeId ? [graph.activeNodeId] : []),
        };
      }

      const next = publishScript({ ...state, liveByDevice }, script, rawForPublish);
      const root = getActiveWorkflowRoot();
      const switchedWorkflow =
        applyStructure &&
        (!deviceId || deviceId === SCRIPT_SCOPE) &&
        normalizeSnapshotKey(root) !== normalizeSnapshotKey(state.flowHistoryRoot);
      return {
        ...mergeWorkflowSnapshot(state, next),
        liveByDevice,
        ...(switchedWorkflow ? { flowUndo: [], flowRedo: [], flowHistoryRoot: root } : {}),
      };
    });
  },

  setVariables: async (_deviceId, variables) => {
    const raw = rawFor(get(), SCRIPT_SCOPE);
    if (!raw) {
      return;
    }
    await graphSave({ ...raw, variables });
    const saved = await graphGet();
    set((state) =>
      mergeWorkflowSnapshot(state, publishScript(state, placed(saved, scriptGraph(state)), saved)),
    );
  },

  patchDefaults: async (patch) => {
    if (currentWorkflowIsLive()) {
      get().reportFlowNotice(FLOW_EDIT_LOCKED_HINT);
      return;
    }
    const raw = rawFor(get(), SCRIPT_SCOPE);
    if (!raw) {
      return;
    }
    const nextDefaults: Record<string, unknown> = { ...(raw.defaults ?? {}) };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) {
        delete nextDefaults[key];
      } else {
        nextDefaults[key] = value;
      }
    }
    const nextRaw: GraphPayload = { ...raw, defaults: nextDefaults };
    set((state) => {
      const script = scriptGraph(state);
      if (!script) {
        return { raws: { ...state.raws, [SCRIPT_SCOPE]: nextRaw } };
      }
      return mergeWorkflowSnapshot(state, publishScript(state, script, nextRaw));
    });
    try {
      await graphSave(nextRaw);
    } catch (error) {
      devLog(`保存全局配置失败: ${String(error)}`);
    }
  },

  updateLive: (deviceId, live) =>
    set((state) => {
      const script = scriptGraph(state);
      if (!script || !deviceId) {
        return state;
      }
      const normalized: DeviceLive = {
        node: live.node,
        pending: live.pending,
        detections: live.detections,
        ...(live.activeStepIds !== undefined ? { activeStepIds: live.activeStepIds } : {}),
      };
      if (liveUnchanged(state.liveByDevice[deviceId], normalized)) {
        return state;
      }
      const liveByDevice = {
        ...state.liveByDevice,
        [deviceId]: normalized,
      };
      // 只重算这台设备的视图：其它设备的 GraphData 保持引用，memo 才有意义
      const previous = state.graphs[deviceId];
      return {
        liveByDevice,
        graphs: {
          ...state.graphs,
          [deviceId]: applyLiveToGraph(previous ?? script, normalized),
        },
      };
    }),

  flushWorkflowToEngine: (options) => flushWorkflowToEngineAction(set, get, options),

  saveFlowSteps: (steps, options) => saveFlowStepsAction(set, get, steps, options),

  undoFlow: () => undoFlowAction(set, get),
  redoFlow: () => redoFlowAction(set, get),

  appendFlowModule: async (module, options) => {
    const raw = rawFor(get(), SCRIPT_SCOPE);
    if (!raw) {
      return null;
    }
    const previous = flowStepsInStore(get());
    const built = appendPaletteModule(previous, module);
    if (!built) {
      get().reportFlowNotice(`「${module.label}」不能单独添加`);
      return null;
    }
    const insertIndex = built.steps.findIndex((step) => step.id === built.primaryId);
    const afterStepId = insertIndex > 0 ? (built.steps[insertIndex - 1]?.id ?? null) : null;
    const positions = loadStoredPositions();
    storeStepPositions(
      storePositionsForInsertedSteps(
        built.steps,
        built.insertedIds,
        options?.position ? null : afterStepId,
        positions,
        options?.position,
        { appended: true },
      ),
    );
    await get().saveFlowSteps(built.steps);
    return built.primaryId;
  },

  insertFlowModuleAfter: async (afterStepId, module, options) => {
    const raw = rawFor(get(), SCRIPT_SCOPE);
    if (!raw?.flow) {
      return null;
    }
    const previous = flowStepsInStore(get());
    if (!previous.some((step) => step.id === afterStepId)) {
      return get().appendFlowModule(module);
    }
    const built = buildInsertPaletteModuleAfter(previous, afterStepId, module, options?.handle);
    return commitInsert(get, built, afterStepId, false);
  },

  insertFlowModuleBefore: async (beforeStepId, module) => {
    const raw = rawFor(get(), SCRIPT_SCOPE);
    if (!raw?.flow) {
      return null;
    }
    const previous = flowStepsInStore(get());
    if (!previous.some((step) => step.id === beforeStepId)) {
      return get().appendFlowModule(module);
    }
    const built = buildInsertPaletteModuleBefore(previous, beforeStepId, module);
    return commitInsert(get, built, beforeStepId, true);
  },

  updateFlowStep: async (stepId, patch) => {
    const state = get();
    const raw = rawFor(state, SCRIPT_SCOPE);
    if (!raw?.flow && !scriptGraph(state)?.flow?.steps?.length) {
      return;
    }
    const currentSteps = flowStepsInStore(state);
    const target = currentSteps.find((step) => step.id === stepId);
    // 并行分支数是**结构编辑**：改数字的同时要多退少补分支标记（只改 params 会留下孤儿标记，
    // 或新分支没有 parallelbranch 导致解析失败）。校验/重建都交给 resizeParallelBranches。
    if (target?.type === 'parallel' && patch.params?.branches !== undefined) {
      const requested = Number(patch.params.branches);
      const current = Number(target.params?.branches ?? 2);
      if (!Number.isInteger(requested) || requested < 2 || requested > 4) {
        get().reportFlowNotice('并行分支数必须为 2–4');
        return;
      }
      if (requested !== current) {
        const resized = resizeParallelBranches(currentSteps, stepId, requested);
        if (!resized.ok) {
          get().reportFlowNotice(resized.error);
          return;
        }
        // 分支结构重建后仍要应用同一 patch 里的其它参数（例如完成条件 mode）
        const steps = resized.steps.map((step) =>
          step.id === stepId
            ? { ...step, params: { ...step.params, ...(patch.params ?? {}) } }
            : step,
        );
        await get().saveFlowSteps(steps);
        return;
      }
    }
    const steps = currentSteps.map((step) => {
      if (step.id !== stepId) {
        return step;
      }
      const type = patch.type ?? step.type;
      let params = patch.params !== undefined ? patch.params : step.params;
      if (type === 'delay' && params && params.ms !== undefined) {
        params = { ...params, ms: normalizeDelayMs(params.ms) };
      }
      return {
        ...step,
        ...(patch.type !== undefined ? { type: patch.type } : {}),
        ...(params !== undefined ? { params } : {}),
        ...(patch.disabled !== undefined ? { disabled: patch.disabled } : {}),
      };
    });
    await get().saveFlowSteps(steps);
  },

  removeFlowSteps: async (stepIds) => {
    const state = get();
    if (stepIds.length === 0) {
      return;
    }
    const steps = flowStepsInStore(state);
    if (steps.length <= 1) {
      return;
    }
    const { steps: next, removed } = removeStepsFromChain(steps, stepIds);
    if (removed.size === 0 || next.length === steps.length || next.length < 1) {
      return;
    }
    await get().saveFlowSteps(next);
    set((current) => {
      const selectedNodeIds = current.selectedNodeIds.filter((id) => !removed.has(id));
      const selectedNodeId =
        current.selectedNodeId && removed.has(current.selectedNodeId)
          ? (selectedNodeIds[0] ?? null)
          : current.selectedNodeId;
      return { selectedNodeIds, selectedNodeId };
    });
  },

  removeFlowStep: async (stepId) => {
    await get().removeFlowSteps([stepId]);
  },
  removeFlowStepKeepingGap: async (stepId) => {
    await get().removeFlowSteps([stepId]);
  },
  updateRecognizerEnabled: (_deviceId, label, enabled) => {
    set((state) => {
      const currentRaw = rawFor(state, SCRIPT_SCOPE);
      const nextRaw =
        currentRaw && currentRaw.recognizers?.[label]
          ? {
              ...currentRaw,
              recognizers: {
                ...currentRaw.recognizers,
                [label]: { ...currentRaw.recognizers[label], enabled },
              },
            }
          : currentRaw;
      // 最小 patch：只换这一个识别器对象，其它识别器 / flow / live 全部保持引用
      // （启停是高频操作，重建整张图会让画布与素材区一起重渲染）。
      const patchRecognizers = (items: GraphData['recognizers']): GraphData['recognizers'] =>
        items.map((item) => (item.label === label ? { ...item, enabled } : item));
      const script = scriptGraph(state);
      if (!script) {
        return currentRaw ? { raws: { ...state.raws, [SCRIPT_SCOPE]: currentRaw } } : state;
      }
      const graphs: Record<string, GraphData> = {
        [SCRIPT_SCOPE]: { ...script, recognizers: patchRecognizers(script.recognizers) },
      };
      for (const [id, graph] of Object.entries(state.graphs)) {
        if (id === SCRIPT_SCOPE) {
          continue;
        }
        graphs[id] = { ...graph, recognizers: patchRecognizers(graph.recognizers) };
      }
      const raws = nextRaw ? { ...state.raws, [SCRIPT_SCOPE]: nextRaw } : state.raws;
      return mergeWorkflowSnapshot(state, { graphs, raws });
    });
  },
  updateRecognizerSearch: (_deviceId, label, search) => {
    set((state) => {
      const currentRaw = rawFor(state, SCRIPT_SCOPE);
      const spec = currentRaw?.recognizers?.[label];
      let nextRaw = currentRaw;
      if (currentRaw && spec) {
        const nextSpec: Record<string, unknown> = { ...spec };
        if (search === 'full') {
          nextSpec.search = 'full';
        } else {
          // 默认值不落盘（与引擎一致）：切回 region 就删掉，内容文件保持干净
          delete nextSpec.search;
        }
        nextRaw = {
          ...currentRaw,
          recognizers: { ...currentRaw.recognizers, [label]: nextSpec },
        };
      }
      const next = patchScript(
        state,
        (script) => ({
          ...script,
          recognizers: script.recognizers.map((item) =>
            item.label === label ? { ...item, search } : item,
          ),
        }),
        nextRaw,
      );
      return next ? mergeWorkflowSnapshot(state, next) : state;
    });
  },

  wrapFlowSelectionInLoop: async (count = 10) => {
    const steps = flowStepsInStore(get());
    const selectedIds = get().selectedNodeIds;
    const result = wrapSelectionInLoop(steps, selectedIds, count);
    if (!result.ok) {
      get().reportFlowNotice(result.error);
      return null;
    }
    const beforeIds = new Set(steps.map((step) => step.id));
    const newLoop = result.steps.find((step) => step.type === 'loop' && !beforeIds.has(step.id));
    await get().saveFlowSteps(result.steps);
    if (newLoop) {
      get().selectNode(newLoop.id);
    }
    return newLoop?.id ?? null;
  },

  moveFlowStepAfter: async (stepId, afterStepId, options) => {
    const previousSteps = flowStepsInStore(get());
    if (previousSteps.length === 0 || stepId === afterStepId) {
      return;
    }
    const result = structureFromStepReorder(previousSteps, stepId, {
      anchorStepId: afterStepId,
      placement: 'after',
      ...(options?.handle ? { handleId: options.handle } : {}),
    });
    if (!result.ok) {
      get().reportFlowNotice(result.error);
      return;
    }
    await get().saveFlowSteps(result.steps);
  },

  reorderFlowStepBefore: async (stepId, beforeStepId) => {
    const previousSteps = flowStepsInStore(get());
    if (previousSteps.length === 0 || stepId === beforeStepId) {
      return;
    }
    const result = structureFromStepReorder(previousSteps, stepId, {
      anchorStepId: beforeStepId,
      placement: 'before',
    });
    if (!result.ok) {
      get().reportFlowNotice(result.error);
      return;
    }
    await get().saveFlowSteps(result.steps);
  },

  connectFlowSteps: async (sourceId, targetId, sourceHandle, targetHandle) => {
    const previousSteps = flowStepsInStore(get());
    if (previousSteps.length === 0) {
      return null;
    }
    const result = structureFromCanvasLink(previousSteps, sourceId, targetId, sourceHandle, targetHandle);
    if (!result.ok) {
      get().reportFlowNotice(result.error);
      return result.error;
    }
    await get().saveFlowSteps(result.steps);
    return null;
  },

  disconnectFlowEdge: async (sourceId, targetId, sourceHandle, targetHandle) => {
    const previousSteps = flowStepsInStore(get());
    if (previousSteps.length === 0) {
      return null;
    }
    const result = disconnectSteps(previousSteps, {
      sourceId,
      targetId,
      sourceHandle,
      targetHandle,
    });
    if (!result.ok) {
      get().reportFlowNotice(result.error);
      return result.error;
    }
    await get().saveFlowSteps(result.steps);
    return null;
  },

  flowNotice: null,

  reportFlowNotice: (text) => {
    devLog(`工作流提示: ${text}`);
    set({ flowNotice: { id: ++flowNoticeSeq, text } });
  },

  clearFlowNotice: (id) =>
    set((state) => (id === undefined || state.flowNotice?.id === id ? { flowNotice: null } : state)),
}));

/** 把插入结果写进画布 + 摆位；失败就提示原因，不改任何东西 */
async function commitInsert(
  get: () => GraphState,
  built: PaletteInsertOutcome,
  anchorId: string,
  before: boolean,
): Promise<string | null> {
  if (!built.ok) {
    get().reportFlowNotice(built.error);
    return null;
  }
  const positions = loadStoredPositions();
  storeStepPositions(
    storePositionsForInsertedSteps(built.steps, built.insertedIds, anchorId, positions, undefined, {
      before,
    }),
  );
  await get().saveFlowSteps(built.steps);
  return built.primaryId;
}
