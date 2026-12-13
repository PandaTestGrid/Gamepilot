/**
 * 策略运行日志：把 `policy_*` 事件整理成「行为树运行日志」面板的行。
 *
 * 只认当前工作流 + 当前 runId 的事件（切工作流/重新运行后不混旧日志）；
 * 节点名按文档里的 label 显示，文档里没有的 node id 原样显示。
 */
import type { TraceEventView } from '@/types';

import { policyTypeLabel } from './policy-meta';
import { findPolicyNode } from './policy-model';
import { normalizePolicyStatus } from './policy-runtime';
import type { PolicyDoc, PolicyNodeStatus } from './types';

const POLICY_EVENTS = new Set<string>(['policy_started', 'policy_node_status', 'policy_stopped']);

const STATUS_LABELS: Readonly<Record<PolicyNodeStatus, string>> = {
  idle: '空闲',
  running: '运行中',
  success: '成功',
  failed: '失败',
};

export interface PolicyLogRow {
  readonly key: string;
  readonly ts: number;
  readonly label: string;
  /** 节点显示名；开始/停止行是空串 */
  readonly node: string;
  /** 节点行才有状态（开始/停止为 null） */
  readonly status: PolicyNodeStatus | null;
  readonly ms: number;
  readonly error: string | null;
  /** 开始/停止事件的说明文字（引擎 message） */
  readonly message: string;
}

export interface PolicyLogFilter {
  /** 当前运行的 runId；不传则不过滤（只按工作流过滤） */
  readonly runId?: string | undefined;
  /** 当前工作流目录；不传则不过滤 */
  readonly workflowRoot?: string | undefined;
  /** 最多保留最后多少行（日志面板不需要无限长） */
  readonly limit?: number;
}

function rootKey(value: string | undefined): string {
  return (value ?? '').replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function durationOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function nodeNameOf(doc: PolicyDoc, id: string): string {
  const node = findPolicyNode(doc, id);
  if (!node) {
    return id;
  }
  return node.label.trim() || policyTypeLabel(node.type);
}

/** 事件流 → 日志行（先序，截取最后 `limit` 行）。 */
export function policyLogRows(
  doc: PolicyDoc,
  events: readonly TraceEventView[],
  filter: PolicyLogFilter = {},
): PolicyLogRow[] {
  const rows: PolicyLogRow[] = [];
  const wantedRoot = rootKey(filter.workflowRoot);
  for (const event of events) {
    if (!POLICY_EVENTS.has(String(event.type))) {
      continue;
    }
    if (wantedRoot && event.workflowRoot && rootKey(event.workflowRoot) !== wantedRoot) {
      continue;
    }
    const runId = textOf(event.extra?.runId);
    if (filter.runId && runId && runId !== filter.runId) {
      continue;
    }
    const message = textOf(event.message);
    if (event.type === 'policy_started') {
      rows.push({
        key: `${event.seq}:${event.type}`,
        ts: event.ts,
        label: '开始运行',
        node: '',
        status: null,
        ms: 0,
        error: null,
        message,
      });
      continue;
    }
    if (event.type === 'policy_stopped') {
      const error = textOf(event.extra?.error) || null;
      rows.push({
        key: `${event.seq}:${event.type}`,
        ts: event.ts,
        label: error ? '运行异常' : '已停止',
        node: '',
        status: null,
        ms: 0,
        error,
        message,
      });
      continue;
    }
    const status = normalizePolicyStatus(event.extra?.status);
    const nodeId = event.node ?? '';
    rows.push({
      key: `${event.seq}:${event.type}`,
      ts: event.ts,
      label: status ? STATUS_LABELS[status] : '状态变化',
      node: nodeId ? nodeNameOf(doc, nodeId) : '',
      status: status ?? null,
      ms: durationOf(event.extra?.ms),
      error: textOf(event.extra?.error) || null,
      message,
    });
  }
  const limit = filter.limit ?? 300;
  return rows.length > limit ? rows.slice(-limit) : rows;
}
