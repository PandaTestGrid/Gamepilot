import { describe, expect, it } from 'vitest';

import { layoutPolicy } from '@/lib/policy/policy-layout';
import {
  POLICY_IDLE_RUNTIME,
  policyRuntimeFor,
  syncPolicyFlowNodes,
  withPolicyNodeView,
} from '@/lib/policy/policy-node-data';
import type { PolicyDoc, PolicyNode } from '@/lib/policy/types';

function node(id: string, type: string, children: PolicyNode[] = []): PolicyNode {
  return { id, type, label: '', claim: [], params: {}, children };
}

const doc: PolicyDoc = {
  version: 1,
  name: '',
  meta: {},
  root: node('root', 'selector', [node('a', 'skill'), node('b', 'skill')]),
};

describe('运行态注入（不触发整棵树重渲染）', () => {
  it('空闲节点共用常量；缺失快照时状态取 status map', () => {
    expect(policyRuntimeFor('a', {}, {})).toBe(POLICY_IDLE_RUNTIME);
    expect(policyRuntimeFor('a', { a: 'running' }, {})).toEqual({
      status: 'running',
      ms: 0,
      totalMs: 0,
      error: null,
    });
    expect(
      policyRuntimeFor('a', { a: 'failed' }, { a: { status: 'failed', ms: 5, totalMs: 6, error: '超时' } }),
    ).toEqual({ status: 'failed', ms: 5, totalMs: 6, error: '超时' });
  });

  it('只有真正变化的节点换对象，其余保持引用', () => {
    const idlePatch = {
      status: 'idle' as const,
      runtime: POLICY_IDLE_RUNTIME,
      selected: false,
      locked: false,
    };
    const prepared = syncPolicyFlowNodes(layoutPolicy(doc).nodes, () => idlePatch);
    const unchanged = syncPolicyFlowNodes(prepared, () => idlePatch);
    expect(unchanged).toBe(prepared);
    expect(unchanged[0]).toBe(prepared[0]);

    const selected = syncPolicyFlowNodes(prepared, (id) => ({ ...idlePatch, selected: id === 'a' }));
    expect(selected).not.toBe(prepared);
    expect(selected[0]).toBe(prepared[0]);
    expect(selected[1]!.selected).toBe(true);

    const running = syncPolicyFlowNodes(prepared, (id) => ({
      ...idlePatch,
      status: id === 'a' ? 'running' : 'idle',
      runtime:
        id === 'a'
          ? { status: 'running' as const, ms: 12, totalMs: 34, error: null }
          : POLICY_IDLE_RUNTIME,
    }));
    expect(running[0]).toBe(prepared[0]);
    expect(running[1]).not.toBe(prepared[1]);
    expect(running[1]!.data.runtime).toEqual({ status: 'running', ms: 12, totalMs: 34, error: null });
    expect(running[2]).toBe(prepared[2]);
  });

  it('相同运行态的新对象不引起节点替换', () => {
    const nodes = layoutPolicy(doc).nodes;
    const first = withPolicyNodeView(nodes[1]!, {
      status: 'running',
      runtime: { status: 'running', ms: 3, totalMs: 9, error: null },
      selected: false,
      locked: false,
    });
    const second = withPolicyNodeView(first, {
      status: 'running',
      runtime: { status: 'running', ms: 3, totalMs: 9, error: null },
      selected: false,
      locked: false,
    });
    expect(second).toBe(first);
    expect(second.data.runtime).toBe(first.data.runtime);
  });

  it('落点高亮切换只在目标变化时换对象', () => {
    const nodes = layoutPolicy(doc).nodes;
    const base = {
      status: 'idle' as const,
      runtime: POLICY_IDLE_RUNTIME,
      selected: false,
      locked: false,
    };
    const withDrop = withPolicyNodeView(nodes[0]!, { ...base, dropTarget: true });
    expect(withDrop.data.dropTarget).toBe(true);
    expect(withPolicyNodeView(withDrop, { ...base, dropTarget: true })).toBe(withDrop);
  });
});
