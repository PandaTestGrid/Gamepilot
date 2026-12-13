import { describe, expect, it } from 'vitest';

import {
  policySnapshotRuntime,
  policySnapshotStatuses,
  runtimesFromEvents,
  statusesFromEvents,
} from '@/lib/policy/policy-runtime';
import type { PolicyDoc, PolicyNode } from '@/lib/policy/types';
import type { TraceEventView } from '@/types';

function node(id: string, type: string, children: PolicyNode[] = []): PolicyNode {
  return { id, type, label: '', claim: [], params: {}, children };
}

const doc: PolicyDoc = {
  version: 1,
  name: '',
  meta: {},
  root: node('root', 'selector', [node('a', 'skill'), node('b', 'compare')]),
};

function event(
  seq: number,
  type: TraceEventView['type'],
  nodeId: string | null,
  extra?: Record<string, unknown>,
): TraceEventView {
  return { seq, ts: seq, type, deviceId: 'dev', node: nodeId, edge: null, message: '', ...(extra ? { extra } : {}) };
}

describe('策略节点运行态', () => {
  it('只认文档里存在的节点 id（步骤 id 不会被误点亮）', () => {
    expect(
      statusesFromEvents(doc, [event(1, 'step_started', 'a'), event(2, 'step_started', 's_other')]),
    ).toEqual({ a: 'running' });
    expect(statusesFromEvents(doc, [event(1, 'step_started', null)])).toEqual({});
  });

  it('失败/成功/再次进入按最新事件覆盖', () => {
    expect(statusesFromEvents(doc, [event(1, 'step_started', 'a'), event(2, 'step_finished', 'a')])).toEqual({
      a: 'success',
    });
    expect(statusesFromEvents(doc, [event(1, 'step_started', 'a'), event(2, 'step_failed', 'a')])).toEqual({
      a: 'failed',
    });
    // 循环重入：成功之后再次开始 → running
    expect(
      statusesFromEvents(doc, [
        event(1, 'step_started', 'a'),
        event(2, 'step_finished', 'a'),
        event(3, 'action_executed', 'a'),
      ]),
    ).toEqual({ a: 'running' });
  });

  it('策略状态支持 failure 映射、idle复位及run/workflow隔离', () => {
    const make = (status: string, runId = 'new', workflowRoot = '/wf'): TraceEventView => ({
      ...event(1, 'policy_node_status', 'a'), workflowRoot, extra: { status, runId },
    });
    expect(statusesFromEvents(doc, [make('success', 'old'), make('failure')], 'new', '/wf')).toEqual({ a: 'failed' });
    expect(statusesFromEvents(doc, [make('success'), make('idle')], 'new', '/wf')).toEqual({ a: 'idle' });
    expect(statusesFromEvents(doc, [make('success', 'new', '/other')], 'new', '/wf')).toEqual({});
    expect(statusesFromEvents(doc, [make('success'), { ...event(2, 'policy_stopped', null), extra: { runId: 'new' } }], 'new', '/wf')).toEqual({});
  });

  it('运行快照：新版对象结构解析 status/ms/totalMs/error', () => {
    const nodes = {
      a: { status: 'running', ms: 12, totalMs: 34, error: null },
      b: { status: 'failure', ms: 5, totalMs: 6, error: '找不到目标' },
      root: { status: 'success', ms: 0, totalMs: 40, error: null },
    };
    expect(policySnapshotStatuses(nodes)).toEqual({ a: 'running', b: 'failed', root: 'success' });
    expect(policySnapshotRuntime(nodes)).toEqual({
      a: { status: 'running', ms: 12, totalMs: 34, error: null },
      b: { status: 'failed', ms: 5, totalMs: 6, error: '找不到目标' },
      root: { status: 'success', ms: 0, totalMs: 40, error: null },
    });
  });

  it('运行快照兼容旧引擎：只有字符串 status', () => {
    expect(policySnapshotStatuses({ a: 'running', b: 'failed' })).toEqual({ a: 'running', b: 'failed' });
    expect(policySnapshotRuntime({ a: 'running' })).toEqual({
      a: { status: 'running', ms: 0, totalMs: 0, error: null },
    });
    expect(policySnapshotStatuses({ a: 'nope', b: { status: 'nope' } })).toEqual({});
  });

  it('事件 extra 的耗时/失败原因进入运行态 map', () => {
    const events = [
      { ...event(1, 'policy_node_status', 'a'), workflowRoot: '/wf', extra: { status: 'running', runId: 'r', ms: 7, totalMs: 11 } },
      { ...event(2, 'policy_node_status', 'b'), workflowRoot: '/wf', extra: { status: 'failure', runId: 'r', ms: 9, totalMs: 9, error: '超时' } },
    ];
    expect(runtimesFromEvents(doc, events, 'r', '/wf')).toEqual({
      a: { status: 'running', ms: 7, totalMs: 11, error: null },
      b: { status: 'failed', ms: 9, totalMs: 9, error: '超时' },
    });
    // 老事件（无 extra 耗时）也补成 0，不让界面出现 NaN
    expect(runtimesFromEvents(doc, [event(1, 'step_started', 'a')])).toEqual({
      a: { status: 'running', ms: 0, totalMs: 0, error: null },
    });
  });
});
