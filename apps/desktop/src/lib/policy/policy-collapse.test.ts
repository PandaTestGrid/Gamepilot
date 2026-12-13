import { beforeEach, describe, expect, it } from 'vitest';

import {
  loadPolicyCollapsed,
  prunePolicyCollapsed,
  savePolicyCollapsed,
  togglePolicyCollapsed,
} from '@/lib/policy/policy-collapse';
import type { PolicyNode } from '@/lib/policy/types';

function node(id: string, children: PolicyNode[] = []): PolicyNode {
  return { id, type: 'sequence', label: '', claim: [], params: {}, children };
}

describe('策略画布折叠状态', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('按工作流目录保存/读取；坏数据当没有', () => {
    savePolicyCollapsed('C:/wf/a', new Set(['n1', 'n2']));
    savePolicyCollapsed('C:/wf/b', new Set(['n3']));
    expect([...loadPolicyCollapsed('C:/wf/a')]).toEqual(['n1', 'n2']);
    expect([...loadPolicyCollapsed('C:/wf/b')]).toEqual(['n3']);

    window.localStorage.setItem('gamepilot.policy-collapsed:v1:C:/wf/bad', '{oops');
    expect(loadPolicyCollapsed('C:/wf/bad').size).toBe(0);
    window.localStorage.setItem('gamepilot.policy-collapsed:v1:C:/wf/bad', JSON.stringify({ a: 1 }));
    expect(loadPolicyCollapsed('C:/wf/bad').size).toBe(0);
  });

  it('折叠/展开切换不影响原集合', () => {
    const current = new Set(['a']);
    const next = togglePolicyCollapsed(current, 'b');
    expect([...next]).toEqual(['a', 'b']);
    expect([...current]).toEqual(['a']);
    expect([...togglePolicyCollapsed(next, 'a')]).toEqual(['b']);
  });

  it('剪掉树里不存在的折叠 id', () => {
    const next = prunePolicyCollapsed(new Set(['a', 'd', 'ghost']), [node('a', [node('b', [node('c')])])]);
    expect([...next]).toEqual(['a']);
  });
});
