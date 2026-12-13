import { describe, expect, it } from 'vitest';

import { policyLogRows } from '@/lib/policy/policy-log';
import type { PolicyDoc } from '@/lib/policy/types';
import type { TraceEventView } from '@/types';

const DOC: PolicyDoc = {
  version: 1,
  name: '',
  meta: {},
  root: {
    id: 'root',
    type: 'selector',
    label: '主循环',
    claim: [],
    params: {},
    children: [
      { id: 'hit', type: 'skill', label: '攻击', claim: [], params: {}, children: [] },
    ],
  },
};

function event(seq: number, type: string, extra: Record<string, unknown> = {}, node = ''): TraceEventView {
  return {
    deviceId: 'dev',
    seq,
    ts: 1700000000 + seq,
    type: type as unknown as TraceEventView['type'],
    node: node || null,
    edge: null,
    message: '',
    workflowRoot: '/wf',
    extra: { runId: 'run-1', ...extra },
  };
}

describe('策略运行日志行', () => {
  it('开始/节点状态/停止整理成中文行，带节点名、状态与耗时', () => {
    const rows = policyLogRows(DOC, [
      event(1, 'policy_started'),
      event(2, 'policy_node_status', { status: 'running', ms: 12, totalMs: 34 }, 'root'),
      event(3, 'policy_node_status', { status: 'failure', ms: 5, totalMs: 5, error: '找不到目标' }, 'hit'),
      event(4, 'policy_stopped', { error: '设备断开' }),
    ]);
    expect(rows.map((row) => [row.label, row.node, row.status, row.ms, row.error])).toEqual([
      ['开始运行', '', null, 0, null],
      ['运行中', '主循环', 'running', 12, null],
      ['失败', '攻击', 'failed', 5, '找不到目标'],
      ['运行异常', '', null, 0, '设备断开'],
    ]);
  });

  it('只保留当前工作流 + 当前 runId 的 policy 事件，并截取最后 N 行', () => {
    const rows = policyLogRows(
      DOC,
      [
        event(1, 'policy_started', { runId: 'old' }),
        event(2, 'step_started', {}, 'root'),
        { ...event(3, 'policy_started'), workflowRoot: '/other' },
        event(4, 'policy_started'),
        event(5, 'policy_node_status', { status: 'success' }, 'hit'),
      ],
      { runId: 'run-1', workflowRoot: '/wf', limit: 1 },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.label).toBe('成功');
    expect(rows[0]?.node).toBe('攻击');
  });

  it('文档里没有的节点 id 原样显示；状态缺失时用"状态变化"兜底', () => {
    const rows = policyLogRows(DOC, [event(1, 'policy_node_status', {}, 'ghost')]);
    expect(rows[0]?.node).toBe('ghost');
    expect(rows[0]?.label).toBe('状态变化');
  });
});
