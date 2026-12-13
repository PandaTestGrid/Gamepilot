/**
 * 工作流生命周期：录操作、刷新/切换当前工作流、引擎已切后的回显。
 *
 * 与 store 的关系同 `run-control.ts`：由 store 以 `action(set, get, ...args)` 调用，
 * 本模块不 import session.store（避免模块环）。
 */
import { toGraphData } from '@/lib/flow/graph-adapter';
import { setPositionScope } from '@/lib/flow/node-positions';
import { devLog, graphGet, projectGet, projectSet, recordAction } from '@/lib/rpc';
import { workflowRootKey } from '@/lib/workflow/workflow-root';
import { setActiveWorkflowRoot } from '@/lib/workflow/workflow-active-root';
import { flushWorkflowSaves } from '@/lib/workflow/workflow-save-flush';
import { useGraphStore, WORKFLOW_SCOPE } from '@/stores/graph.store';
import { clearTemplateCache } from '@/stores/template.store';
import { useUiStore } from '@/stores/ui.store';

import { applyWorkflowGraph } from './graph-sync';
import { workflowCatalogOrNull } from './library-access';
import { withDeviceSession } from './transport';
import type { SessionGet, SessionSet } from './types';

export async function recordStepAction(
  set: SessionSet,
  get: SessionGet,
  deviceId: string,
  action: Record<string, unknown>,
): Promise<string | null> {
  if (!get().ready[deviceId]) {
    set({ error: '设备未连接：录操作需要先连上设备（否则不知道该录到哪个界面）' });
    return null;
  }
  // 录下来的边要落进当前工作流：没有就先指路
  if (!get().currentWorkflow?.root) {
    set({ error: '还没有工作流：先在右栏「工作区」新建一个工作流' });
    return null;
  }
  try {
    const result = await withDeviceSession(deviceId, () => recordAction(deviceId, action));
    useGraphStore
      .getState()
      .setGraph(deviceId, toGraphData(deviceId, result.graph, get().frames[deviceId]), result.graph, {
        applyStructure: true,
      });
    const stepId = result.stepId ?? result.edgeId;
    if (stepId) {
      useGraphStore.getState().selectNode(stepId);
    }
    devLog(`录制模块 ${stepId}: ${String(action.type)}`);
    return stepId ?? null;
  } catch (error) {
    set({ error: `录制失败: ${error instanceof Error ? error.message : String(error)}` });
    return null;
  }
}

export async function refreshCurrentWorkflowAction(set: SessionSet, get: SessionGet): Promise<void> {
  try {
    set({ currentWorkflow: await projectGet(), error: null });
    await get().syncCurrentWorkflow();
  } catch (error) {
    devLog(`project.get 失败: ${String(error)}`);
  }
}

export async function switchWorkflowAction(
  set: SessionSet,
  get: SessionGet,
  dir: string,
): Promise<void> {
  get().enterWorkflowSwitch(dir);
  try {
    // 切走之前先让策略 / Jev 的防抖草稿落地（它们各自也会在卸载时兜底）。
    await flushWorkflowSaves();
    const catalog = workflowCatalogOrNull();
    const known = catalog ? await catalog.hasWorkflow(dir) : true;
    if (!known) {
      // 工作区列表只装当前工作区：标签可能来自别的工作区（多开工作区时 localStorage 里会留着），
      // 也可能只是列表还没刷新。父目录不是已登记工作区才当成"工作流已删除"。
      const workspaceReady = catalog ? await catalog.switchToWorkflowWorkspace(dir) : true;
      if (!workspaceReady) {
        useUiStore.getState().closeWorkflowTab(dir);
        set({ error: '这个工作流已被删除或不存在，标签已关闭' });
        return;
      }
    }
    useGraphStore.getState().cacheActiveWorkflowSnapshot();
    useUiStore.setState({ recordActionMode: false, draft: null });
    try {
      // create=false：切过去的目录必须真的存在，否则会把它建回来；目录已删时引擎拒绝
      await projectSet(dir, false);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('不存在') || message.includes('工作流目录')) {
        useUiStore.getState().closeWorkflowTab(dir);
        set({ error: '这个工作流已被删除或不存在，标签已关闭' });
        return;
      }
      throw error;
    }
    useUiStore.getState().openWorkflowTab(dir);
    await get().syncCurrentWorkflow();
    set({ error: null });
  } catch (error) {
    set({ error: `切换工作流失败: ${error instanceof Error ? error.message : String(error)}` });
  } finally {
    get().leaveWorkflowSwitch();
  }
}

export async function syncCurrentWorkflowAction(set: SessionSet, get: SessionGet): Promise<void> {
  try {
    const info = await projectGet();
    setPositionScope(info.root);
    setActiveWorkflowRoot(info.root);
    clearTemplateCache();
    set({ currentWorkflow: info, error: null });
    if (!info.root) {
      useGraphStore.getState().clearWorkflowGraph();
      useGraphStore.getState().clearDeviceLive();
      return;
    }
    const graph = await graphGet();
    useGraphStore.getState().clearDeviceLive();
    applyWorkflowGraph(WORKFLOW_SCOPE, graph);
    for (const deviceId of Object.keys(get().ready)) {
      if (!get().ready[deviceId]) {
        continue;
      }
      const frame = get().frames[deviceId];
      if (frame) {
        useGraphStore.getState().updateLive(deviceId, {
          node: frame.node,
          pending: frame.pending,
          activeStepIds: frame.activeStepIds,
          detections: frame.detections,
        });
      }
    }
  } catch (error) {
    set({ error: `读取工作流失败: ${error instanceof Error ? error.message : String(error)}` });
  }
}

/** 供 library.store 判断某目录是否仍存在（写在 workflows 里是因为它和切目录同属生命周期）。 */
export function workflowExistsIn(
  workflows: readonly { readonly root: string }[],
  root: string,
): boolean {
  const key = workflowRootKey(root);
  return workflows.some((item) => workflowRootKey(item.root) === key);
}
