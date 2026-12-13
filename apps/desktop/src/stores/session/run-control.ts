/**
 * 运行控制：run 命令世代（避免回包乱序）、runRevision 栅栏、断点/暂停、起停/单步。
 *
 * 与 store 的关系：本模块不 import `session.store.ts`；需要读写 store 时走
 * `session/access.ts` 的运行时句柄（`sessionHandle()`），动作函数由 store 以
 * `action(set, get, ...args)` 的形式调用 —— 公开 API 仍是 `useSessionStore` 上的同名方法。
 */
import { unconnectedFlowRunError } from '@/lib/flow/flow-layout';
import { flowStepTitle } from '@/lib/flow/flow-step-meta';
import { isWorkflowLive } from '@/lib/flow/flow-edit-lock';
import { workflowRootInList, workflowRootKey, withWorkflowRoot } from '@/lib/workflow/workflow-root';
import { devLog, runResume, runStart, runStatus, runStep, runStop, setBreakpoint } from '@/lib/rpc';
import { useEventStore } from '@/stores/event.store';
import { WORKFLOW_SCOPE, useGraphStore } from '@/stores/graph.store';

import { sessionHandle } from './access';
import { flushPendingEngineEvents } from './event-buffer';
import { withDeviceSession } from './transport';
import type { SessionGet, SessionSet } from './types';

/** 命令只允许回写自己这一代；通知可以先于 RPC 回包到达。按设备/工作流隔离。 */
export interface RunCommand {
  kind: 'start' | 'stop' | 'stopped';
  stepId?: string;
}
const runCommands = new Map<string, Map<string, RunCommand>>();
const runRevisions = new Map<string, object>();
const engineRunRevisions = new Map<string, number>();

export function acceptRunRevision(deviceId: string, value: unknown): boolean {
  if (typeof value !== 'number' || !Number.isFinite(value)) return true;
  if (value < (engineRunRevisions.get(deviceId) ?? -1)) return false;
  engineRunRevisions.set(deviceId, value);
  return true;
}

export function reviseRunState(deviceId: string): object {
  const revision = {};
  runRevisions.set(deviceId, revision);
  return revision;
}

/** Drop all local run state when the device session is gone. The revision fence
 * prevents delayed frames from the old transport from resurrecting "running".
 *
 * 但 fence 只跨「同一条 transport」有效：设备断开/重连后新 session 的 revision 会从 1 重新开始，
 * 所以这里删掉记录（而不是写 +∞）——否则新 session 的低 revision 永远被当成过期帧，
 * `device.disconnected` 之后就再也恢复不了运行态。 */
export function clearRunStateForDevice(deviceId: string): void {
  reviseRunState(deviceId);
  engineRunRevisions.delete(deviceId);
  const commands = runCommands.get(deviceId);
  if (commands) {
    for (const root of commands.keys()) commands.set(root, { kind: 'stopped' });
  }
  sessionHandle().setState((current) => ({
    running: { ...current.running, [deviceId]: false },
    runningStartStep: { ...current.runningStartStep, [deviceId]: null },
    runningWorkflowRoots: { ...current.runningWorkflowRoots, [deviceId]: [] },
    loopProgress: { ...current.loopProgress, [deviceId]: {} },
    paused: { ...current.paused, [deviceId]: null },
  }));
}

export function applyRunRoots(
  deviceId: string,
  roots: readonly string[],
  engineRevision?: number,
): void {
  if (!acceptRunRevision(deviceId, engineRevision)) return;
  const normalized = roots.filter((root) => typeof root === 'string' && workflowRootKey(root));
  const unique = normalized.filter((root, index) => !workflowRootInList(normalized.slice(0, index), root));
  reviseRunState(deviceId);
  sessionHandle().setState((current) => {
    const previous = current.runningWorkflowRoots[deviceId] ?? [];
    for (const root of previous) {
      if (!workflowRootInList(unique, root) && runCommand(deviceId, root)?.kind === 'start') {
        setRunCommand(deviceId, root, { kind: 'stopped' });
      }
    }
    const sameRoots =
      previous.length === unique.length && previous.every((root) => workflowRootInList(unique, root));
    const running = unique.length > 0;
    if (sameRoots && current.running[deviceId] === running) return current;
    return {
      running: { ...current.running, [deviceId]: running },
      runningWorkflowRoots: sameRoots
        ? current.runningWorkflowRoots
        : { ...current.runningWorkflowRoots, [deviceId]: unique },
      runningStartStep: running
        ? current.runningStartStep
        : { ...current.runningStartStep, [deviceId]: null },
      paused: running ? current.paused : { ...current.paused, [deviceId]: null },
      loopProgress: running ? current.loopProgress : { ...current.loopProgress, [deviceId]: {} },
    };
  });
}

export async function refreshRunStatus(deviceId: string): Promise<void> {
  const revision = reviseRunState(deviceId);
  try {
    const status = await runStatus(deviceId);
    if (runRevisions.get(deviceId) !== revision || !Array.isArray(status.runningWorkflowRoots)) return;
    applyRunRoots(deviceId, status.runningWorkflowRoots, status.runRevision);
  } catch (error) {
    // 旧引擎可能尚未提供 run.status；不把查询失败误当成停止。
    devLog(`运行状态查询失败: ${error instanceof Error ? error.message : String(error)}`);
  }
}
export function runCommand(deviceId: string, root: string): RunCommand | undefined {
  return runCommands.get(deviceId)?.get(workflowRootKey(root));
}
/** 只读：这台设备当前有命令记录的 root 集合（自然结束时要逐个标记 stopped）。 */
export function runCommandKeys(deviceId: string): readonly string[] {
  return [...(runCommands.get(deviceId)?.keys() ?? [])];
}
export function setRunCommand(deviceId: string, root: string, command: RunCommand): void {
  reviseRunState(deviceId);
  let commands = runCommands.get(deviceId);
  if (!commands) {
    commands = new Map();
    runCommands.set(deviceId, commands);
  }
  commands.set(workflowRootKey(root), command);
}

/** 所有 run 命令/世代/栅栏记录（引擎重启时清空）。 */
export function resetRunControlState(): void {
  runCommands.clear();
  runRevisions.clear();
  engineRunRevisions.clear();
}

/** 引擎重启时把「旧 transport 的栅栏」也丢掉（新会话 revision 从 1 重新数）。 */
export function forgetRunRevision(deviceId: string): void {
  engineRunRevisions.delete(deviceId);
}

export async function startRunAction(
  set: SessionSet,
  get: SessionGet,
  deviceId: string,
  stepId?: string,
): Promise<void> {
  const workflowRoot = get().currentWorkflow?.root ?? '';
  const command: RunCommand = { kind: 'start', stepId };
  setRunCommand(deviceId, workflowRoot, command);
  set({ error: null });
  try {
    // 画布只画用户连过的线：没接进来的模块不跑，先把"哪个没连"说清楚
    const flowSteps = useGraphStore.getState().graphs[WORKFLOW_SCOPE]?.flow?.steps ?? [];
    const orphanError = unconnectedFlowRunError(flowSteps, stepId, flowStepTitle);
    if (orphanError) {
      set({ error: orphanError });
      return;
    }
    // 第一台开跑前把画布刷到引擎；已有设备在跑同一份脚本时不能再 save
    // （引擎会当成改图拒绝，已经在跑的那台也会被热重载冲掉）。
    if (!isWorkflowLive(workflowRoot, get().runningWorkflowRoots)) {
      await useGraphStore.getState().flushWorkflowToEngine({ force: true });
    }
    if (runCommand(deviceId, workflowRoot) !== command) return;
    if (stepId) {
      const steps = useGraphStore.getState().graphs[WORKFLOW_SCOPE]?.flow?.steps ?? [];
      if (!steps.some((step) => step.id === stepId)) {
        set({ error: `找不到模块「${stepId}」：可能已被删除，请刷新工作流后再试` });
        return;
      }
    }
    let sent = false;
    const result = await withDeviceSession(deviceId, () => {
      // withDeviceSession 自动重连后会重试：停止后不得再真正发起旧 start。
      if (runCommand(deviceId, workflowRoot) !== command) return Promise.resolve({ running: false });
      sent = true;
      return runStart(deviceId, stepId, workflowRoot);
    });
    const latest = runCommand(deviceId, workflowRoot);
    if (latest !== command) {
      // stop 可能先于已派发的 start 执行；只有用户仍要停止时才补偿，绝不停止新一代 start。
      if (sent && result.running && latest?.kind === 'stop') await get().stopRun(deviceId, workflowRoot);
      return;
    }
    if (!result.running) return;
    set((current) => ({
      running: { ...current.running, [deviceId]: true },
      runningStartStep: { ...current.runningStartStep, [deviceId]: stepId ?? null },
      runningWorkflowRoots: {
        ...current.runningWorkflowRoots,
        [deviceId]: withWorkflowRoot(current.runningWorkflowRoots[deviceId], workflowRoot, true),
      },
    }));
  } catch (error) {
    if (runCommand(deviceId, workflowRoot) === command) {
      set({ error: error instanceof Error ? error.message : String(error) });
    }
  }
}

export async function stopRunAction(
  set: SessionSet,
  get: SessionGet,
  deviceId: string,
  workflowRoot?: string,
): Promise<void> {
  flushPendingEngineEvents();
  const root = workflowRoot ?? get().currentWorkflow?.root ?? '';
  const command: RunCommand = { kind: 'stop' };
  setRunCommand(deviceId, root, command);
  set({ error: null });
  try {
    const result = await runStop(deviceId, root);
    if (runCommand(deviceId, root) !== command || (result as { superseded?: boolean }).superseded) return;
    if (result.running) {
      // 仍有执行器活着时，单个 boolean 不能证明目标 root 已停止；用权威 roots 确认。
      await refreshRunStatus(deviceId);
      return;
    }
    reviseRunState(deviceId);
    set((current) => {
      const roots = withWorkflowRoot(current.runningWorkflowRoots[deviceId], root, false);
      const still = roots.length > 0;
      return {
        running: { ...current.running, [deviceId]: still },
        runningStartStep: still
          ? current.runningStartStep
          : { ...current.runningStartStep, [deviceId]: null },
        runningWorkflowRoots: { ...current.runningWorkflowRoots, [deviceId]: roots },
        loopProgress: still ? current.loopProgress : { ...current.loopProgress, [deviceId]: {} },
        paused: still ? current.paused : { ...current.paused, [deviceId]: null },
      };
    });
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const message = `停止运行失败: ${rawMessage}`;
    if (rawMessage.includes('设备未连接')) clearRunStateForDevice(deviceId);
    set({ error: message });
    useEventStore.getState().append(deviceId, 'error', { message });
  }
}

export async function resumeRunAction(
  set: SessionSet,
  _get: SessionGet,
  deviceId: string,
): Promise<void> {
  try {
    await runResume(deviceId);
    set((current) => ({ paused: { ...current.paused, [deviceId]: null } }));
  } catch (error) {
    set({ error: error instanceof Error ? error.message : String(error) });
  }
}

export async function stepRunAction(
  set: SessionSet,
  _get: SessionGet,
  deviceId: string,
): Promise<void> {
  try {
    await runStep(deviceId);
    set((current) => ({ paused: { ...current.paused, [deviceId]: null } }));
  } catch (error) {
    set({ error: error instanceof Error ? error.message : String(error) });
  }
}

export async function setStepBreakpointAction(
  set: SessionSet,
  _get: SessionGet,
  deviceId: string,
  stepId: string,
  enabled: boolean,
): Promise<void> {
  try {
    const result = await setBreakpoint(deviceId, stepId, enabled);
    set((current) => ({
      breakpoints: { ...current.breakpoints, [deviceId]: result.breakpoints },
    }));
  } catch (error) {
    set({ error: error instanceof Error ? error.message : String(error) });
  }
}
