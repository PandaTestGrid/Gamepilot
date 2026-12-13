import { describe, expect, it } from 'vitest';

import {
  layoutPolicy,
  POLICY_LEVEL_GAP,
  POLICY_NODE_HEIGHT,
  POLICY_NODE_WIDTH,
  policySubtreeSize,
} from '@/lib/policy/policy-layout';
import type { PolicyDoc, PolicyNode } from '@/lib/policy/types';

function node(id: string, type: string, children: PolicyNode[] = [], params: Record<string, unknown> = {}): PolicyNode {
  return { id, type, label: '', claim: [], params, children };
}

const doc: PolicyDoc = {
  version: 1,
  name: '',
  meta: {},
  root: node('root', 'selector', [node('a', 'sequence', [node('d', 'skill')]), node('c', 'skill')]),
};

describe('策略树布局（自上而下）', () => {
  it('根在最上，子节点下一层；父节点在子树里水平居中', () => {
    const { nodes } = layoutPolicy(doc);
    expect(nodes.map((item) => item.id)).toEqual(['root', 'a', 'd', 'c']);

    const root = nodes[0]!;
    expect(root.position.y).toBe(0);
    expect(root.data.isRoot).toBe(true);

    const firstChild = nodes[1]!;
    expect(firstChild.position.y).toBe(POLICY_NODE_HEIGHT + POLICY_LEVEL_GAP);
    expect(firstChild.position.x).toBe(0);

    const grandChild = nodes[2]!;
    expect(grandChild.position.y).toBe(2 * (POLICY_NODE_HEIGHT + POLICY_LEVEL_GAP));
    expect(grandChild.position.x).toBe(firstChild.position.x);

    const secondChild = nodes[3]!;
    expect(secondChild.position.y).toBe(firstChild.position.y);
    expect(secondChild.position.x).toBe(POLICY_NODE_WIDTH + 24);

    // 根在两个孩子之间居中
    const rootCenter = root.position.x + POLICY_NODE_WIDTH / 2;
    const aCenter = firstChild.position.x + POLICY_NODE_WIDTH / 2;
    const cCenter = secondChild.position.x + POLICY_NODE_WIDTH / 2;
    expect(rootCenter).toBe((aCenter + cCenter) / 2);
  });

  it('每条父子关系一条边，顺序与树一致', () => {
    const { edges } = layoutPolicy(doc);
    expect(edges.map((edge) => edge.id)).toEqual(['root->a', 'a->d', 'root->c']);
  });

  it('标题与连线信息：label 为空退化成类型名；布局不包含运行态', () => {
    const { nodes } = layoutPolicy(doc);
    const firstChild = nodes[1]!;
    expect(firstChild.data.title).toBe('顺序');
    expect(firstChild.data.typeLabel).toBe('顺序');
    expect(firstChild.data.hasChildren).toBe(true);
    expect(firstChild.data.collapsed).toBe(false);
    expect(firstChild.data.hiddenCount).toBe(0);
    expect(nodes[0]!.data.hasChildren).toBe(true);
    expect(nodes[2]!.data.hasChildren).toBe(false);
    // 运行状态由画布单独注入：布局每次结果都不带状态
    expect(firstChild.data.status).toBeUndefined();
    expect(firstChild.data.runtime).toBeUndefined();
  });

  it('折叠节点：子树节点与边都不进布局，父节点标记 hiddenCount', () => {
    const { nodes, edges } = layoutPolicy(doc, { collapsedIds: new Set(['a']) });
    expect(nodes.map((item) => item.id)).toEqual(['root', 'a', 'c']);
    expect(edges.map((edge) => edge.id)).toEqual(['root->a', 'root->c']);
    const collapsedNode = nodes[1]!;
    expect(collapsedNode.data.collapsed).toBe(true);
    expect(collapsedNode.data.hasChildren).toBe(true);
    expect(collapsedNode.data.hiddenCount).toBe(1);
  });

  it('折叠根节点只剩根；折叠叶子不影响布局', () => {
    expect(layoutPolicy(doc, { collapsedIds: new Set(['root']) }).nodes.map((item) => item.id)).toEqual(['root']);
    expect(layoutPolicy(doc, { collapsedIds: new Set(['d', 'c']) }).nodes.map((item) => item.id)).toEqual([
      'root',
      'a',
      'd',
      'c',
    ]);
  });

  it('子树计数（折叠计数的来源）', () => {
    expect(policySubtreeSize(doc.root!)).toBe(4);
    expect(policySubtreeSize(doc.root!.children[0]!)).toBe(2);
    expect(policySubtreeSize(doc.root!.children[1]!)).toBe(1);
  });

  it('空策略产出空布局', () => {
    expect(layoutPolicy({ version: 1, name: '', meta: {}, root: null })).toEqual({ nodes: [], edges: [] });
  });
});
