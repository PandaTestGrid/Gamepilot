import { describe, expect, it } from 'vitest';

import { flowNodeAtPoint, policyDragTargetAt } from '@/lib/policy/policy-drag-target';
import type { PolicyDoc, PolicyNode } from '@/lib/policy/types';

function node(id: string, type: string, children: PolicyNode[] = []): PolicyNode {
  return { id, type, label: '', claim: [], params: {}, children };
}

function docOf(root: PolicyNode): PolicyDoc {
  return { version: 1, name: '', meta: {}, root };
}

const selector = docOf(
  node('p_root', 'root', [
    node('p_sel', 'selector', [node('p_a', 'skill'), node('p_b', 'skill'), node('p_leaf', 'skill')]),
  ]),
);

const positions = [
  { id: 'p_sel', position: { x: 100, y: 0 }, measured: { width: 180, height: 60 } },
  { id: 'p_a', position: { x: 0, y: 100 }, measured: { width: 180, height: 60 } },
  { id: 'p_b', position: { x: 200, y: 100 }, measured: { width: 180, height: 60 } },
  { id: 'p_leaf', position: { x: 400, y: 100 }, measured: { width: 180, height: 60 } },
];

describe('拖拽落点（鼠标位置）', () => {
  it('落点命中卡片（带边缘容差），不按节点中心算', () => {
    expect(flowNodeAtPoint(positions, { x: 5, y: 105 })?.id).toBe('p_a');
    expect(flowNodeAtPoint(positions, { x: -5, y: 99 })?.id).toBe('p_a');
    expect(flowNodeAtPoint(positions, { x: 1000, y: 1000 })).toBeNull();
  });

  it('落在兄弟卡片上 = 同级排序（即使目标本身是叶子）', () => {
    expect(policyDragTargetAt(selector, positions, { x: 450, y: 120 }, 'p_a')).toEqual({
      targetId: 'p_leaf',
      kind: 'sibling',
    });
  });

  it('落在能收子节点的非兄弟上 = 换父（拖动连接）', () => {
    expect(policyDragTargetAt(selector, positions, { x: 150, y: 20 }, 'p_a')).toEqual({
      targetId: 'p_sel',
      kind: 'reparent',
    });
  });
});
