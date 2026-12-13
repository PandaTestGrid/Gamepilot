import { describe, expect, it } from 'vitest';

import { resolvePolicyDrop } from '@/lib/policy/policy-drop-action';
import type { PolicyDoc, PolicyNode } from '@/lib/policy/types';

function node(id: string, type: string, children: PolicyNode[] = []): PolicyNode {
  return { id, type, label: '', claim: [], params: {}, children };
}

function docOf(root: PolicyNode): PolicyDoc {
  return { version: 1, name: '', meta: {}, root };
}

const doc = docOf(
  node('p_root', 'root', [
    node('p_sel', 'selector', [
      node('p_cond', 'compare'),
      node('p_inv', 'inverter'),
      node('p_act', 'skill'),
    ]),
  ]),
);

const positions = [
  { id: 'p_sel', position: { x: 100, y: 0 }, measured: { width: 180, height: 60 } },
  { id: 'p_cond', position: { x: 0, y: 100 }, measured: { width: 180, height: 60 } },
  { id: 'p_inv', position: { x: 200, y: 100 }, measured: { width: 180, height: 60 } },
  { id: 'p_act', position: { x: 400, y: 100 }, measured: { width: 180, height: 60 } },
];

describe('拖到节点上 / 空白处的动作判定', () => {
  it('动作拖到空装饰节点上 = 换父（连接）', () => {
    expect(resolvePolicyDrop(doc, positions, { x: 250, y: 120 }, 'p_act')).toEqual({
      kind: 'reparent',
      targetId: 'p_inv',
    });
  });

  it('空装饰节点拖到叶子上 = 把叶子包进去', () => {
    expect(resolvePolicyDrop(doc, positions, { x: 50, y: 120 }, 'p_inv')).toEqual({
      kind: 'wrap',
      targetId: 'p_cond',
    });
  });

  it('拖到同级叶子/空白处 = 按左右位置排序', () => {
    expect(resolvePolicyDrop(doc, positions, { x: 450, y: 120 }, 'p_cond')).toEqual({ kind: 'reorder' });
    expect(resolvePolicyDrop(doc, positions, { x: 900, y: 900 }, 'p_act')).toEqual({ kind: 'reorder' });
  });

  it('拖到不能收子节点的其它节点上 = 给出原因', () => {
    const foreign = docOf(
      node('p_root', 'root', [
        node('p_sel', 'selector', [node('p_cond', 'compare'), node('p_act', 'skill')]),
        node('p_other', 'compare'),
      ]),
    );
    const nodes = [
      { id: 'p_cond', position: { x: 0, y: 100 }, measured: { width: 180, height: 60 } },
      { id: 'p_act', position: { x: 200, y: 100 }, measured: { width: 180, height: 60 } },
      { id: 'p_other', position: { x: 800, y: 300 }, measured: { width: 180, height: 60 } },
    ];
    const action = resolvePolicyDrop(foreign, nodes, { x: 850, y: 330 }, 'p_act');
    expect(action.kind).toBe('invalid');
    if (action.kind === 'invalid') {
      expect(action.reason.length).toBeGreaterThan(0);
    }
  });
});
