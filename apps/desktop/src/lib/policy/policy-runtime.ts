/** 策略运行态：只接受当前工作流/运行轮次的节点事件，保留老事件映射兼容。 */
import type { TraceEventView } from '@/types';

import { flattenPolicy } from './policy-model';
import type {
  PolicyDoc,
  PolicyNodeRuntime,
  PolicyNodeSnapshots,
  PolicyNodeStatus,
  PolicyRuntimeMap,
  PolicyStatusMap,
} from './types';

const RUNNING_EVENTS = new Set<string>([
  'step_started',
  'action_executed',
  'action_manual',
  'breakpoint_hit',
]);
const SUCCESS_EVENTS = new Set<string>(['step_finished', 'cond_true_done']);
const FAILED_EVENTS = new Set<string>([
  'step_failed',
  'action_failed',
  'step_error_continue',
  'step_error_fallback',
  'error',
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function normalizeRoot(root: string): string {
  return root.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
}

function eventBelongsTo(
  event: TraceEventView,
  runId: string | undefined,
  workflowRoot: string | undefined,
): boolean {
  const root = event.workflowRoot;
  if (workflowRoot && root && normalizeRoot(root) !== normalizeRoot(workflowRoot)) {
    return false;
  }
  if (runId && event.extra?.runId !== runId) {
    return false;
  }
  return true;
}

function durationOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function errorOf(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

/** 事件 extra / 快照项 → 运行态；没有可识别 status 时返回 null。 */
function runtimeOf(statusValue: unknown, extra: Record<string, unknown>): PolicyNodeRuntime | null {
  const status = normalizePolicyStatus(statusValue);
  if (!status) {
    return null;
  }
  return {
    status,
    ms: durationOf(extra.ms),
    totalMs: durationOf(extra.totalMs),
    error: errorOf(extra.error),
  };
}

/** 原始快照项（字符串 status 或 {status, ms, totalMs, error}）→ 运行态。 */
export function policyRuntimeOfSnapshot(raw: unknown): PolicyNodeRuntime | null {
  if (typeof raw === 'string') {
    return runtimeOf(raw, {});
  }
  const record = asRecord(raw);
  if (!record) {
    return null;
  }
  return runtimeOf(record.status, record);
}

/** 只保留最新一条事件决定状态：循环再次进入同一节点时会从 success 回到 running。 */
export function statusesFromEvents(
  doc: PolicyDoc,
  events: readonly TraceEventView[],
  runId?: string,
  workflowRoot?: string,
): PolicyStatusMap {
  const ids = new Set(flattenPolicy(doc).map((row) => row.node.id));
  const statuses: Record<string, PolicyNodeStatus> = {};
  for (const event of events) {
    if (!eventBelongsTo(event, runId, workflowRoot)) continue;
    if (event.type === 'policy_started' || event.type === 'policy_stopped') {
      for (const id of Object.keys(statuses)) delete statuses[id];
      continue;
    }
    if (!event.node || !ids.has(event.node)) {
      continue;
    }
    if (event.type === 'policy_node_status') {
      const status = normalizePolicyStatus(event.extra?.status);
      if (status) statuses[event.node] = status;
    } else if (FAILED_EVENTS.has(event.type)) {
      statuses[event.node] = 'failed';
    } else if (SUCCESS_EVENTS.has(event.type)) {
      statuses[event.node] = 'success';
    } else if (RUNNING_EVENTS.has(event.type)) {
      statuses[event.node] = 'running';
    }
  }
  return statuses;
}

export function normalizePolicyStatus(value: unknown): PolicyNodeStatus | undefined {
  if (value === 'failure' || value === 'failed') return 'failed';
  return value === 'idle' || value === 'running' || value === 'success' ? value : undefined;
}

/** 事件流 → 节点状态 + 耗时（失败带原因）。 */
export function runtimesFromEvents(
  doc: PolicyDoc,
  events: readonly TraceEventView[],
  runId?: string,
  workflowRoot?: string,
): PolicyRuntimeMap {
  const ids = new Set(flattenPolicy(doc).map((row) => row.node.id));
  const runtimes: Record<string, PolicyNodeRuntime> = {};
  for (const event of events) {
    if (!eventBelongsTo(event, runId, workflowRoot)) continue;
    if (event.type === 'policy_started' || event.type === 'policy_stopped') {
      for (const id of Object.keys(runtimes)) delete runtimes[id];
      continue;
    }
    if (!event.node || !ids.has(event.node)) {
      continue;
    }
    const extra = asRecord(event.extra) ?? {};
    if (event.type === 'policy_node_status') {
      const runtime = runtimeOf(extra.status, extra);
      if (runtime) runtimes[event.node] = runtime;
      continue;
    }
    const status = FAILED_EVENTS.has(event.type)
      ? 'failed'
      : SUCCESS_EVENTS.has(event.type)
        ? 'success'
        : RUNNING_EVENTS.has(event.type)
          ? 'running'
          : undefined;
    if (status) {
      runtimes[event.node] = runtimeOf(status, extra) ?? {
        status,
        ms: 0,
        totalMs: 0,
        error: null,
      };
    }
  }
  return runtimes;
}

export function policySnapshotStatuses(nodes: PolicyNodeSnapshots | undefined): PolicyStatusMap {
  const statuses: Record<string, PolicyNodeStatus> = {};
  for (const [id, raw] of Object.entries(nodes ?? {})) {
    const runtime = policyRuntimeOfSnapshot(raw);
    if (runtime) statuses[id] = runtime.status;
  }
  return statuses;
}

export function policySnapshotRuntime(nodes: PolicyNodeSnapshots | undefined): PolicyRuntimeMap {
  const runtimes: Record<string, PolicyNodeRuntime> = {};
  for (const [id, raw] of Object.entries(nodes ?? {})) {
    const runtime = policyRuntimeOfSnapshot(raw);
    if (runtime) runtimes[id] = runtime;
  }
  return runtimes;
}
