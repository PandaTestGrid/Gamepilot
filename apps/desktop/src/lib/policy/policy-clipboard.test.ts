import { describe, expect, it } from 'vitest';

import {
  clonePolicySubtree,
  copyPolicySubtree,
  pastePolicySubtree,
  policyPasteBlockedReason,
} from '@/lib/policy/policy-clipboard';
import type { PolicyDoc, PolicyNode } from '@/lib/policy/types';

function node(id: string, type: string, children: PolicyNode[] = [], params: Record<string, unknown> = {}): PolicyNode {
  return { id, type, label: id, claim: [], params, children };
}

function docOf(root: PolicyNode | null): PolicyDoc {
  return { version: 1, name: '', meta: {}, root };
}

function ids(node: PolicyNode): string[] {
  return [node.id, ...node.children.flatMap(ids)];
}

describe('策略子树克隆', () => {
  it('深拷贝整棵子树：结构与参数独立，可生成全新 id', () => {
    const source = node('a', 'sequence', [node('b', 'skill', [], { action: { type: 'click', x: 0.5, y: 0.5 } })], {
      items: [{ key: 'detections.A' }],
    });
    const copy = clonePolicySubtree(source);
    expect(ids(copy)).toEqual(['a', 'b']);
    expect(copy.params).toEqual(source.params);
    expect(copy.params).not.toBe(source.params);
    expect(copy.children[0]!.params).not.toBe(source.children[0]!.params);

    let counter = 0;
    const reidentified = clonePolicySubtree(source, () => `n_${++counter}`);
    expect(ids(reidentified)).toEqual(['n_1', 'n_2']);
  });

  it('复制进剪贴板：保持原 id 快照，文档不存在时报原因', () => {
    const doc = docOf(node('root', 'selector', [node('a', 'skill')]));
    const copied = copyPolicySubtree(doc, 'a');
    expect(copied.error).toBeNull();
    expect(copied.node?.id).toBe('a');
    expect(copyPolicySubtree(doc, 'ghost').error).toContain('找不到节点');
    expect(copyPolicySubtree(docOf(null), 'a').error).toContain('为空');
  });
});

describe('粘贴子树', () => {
  it('粘贴为选中节点的子节点并生成新 id（不影响源树）', () => {
    const doc = docOf(node('root', 'sequence', [node('a', 'sequence', [node('a1', 'skill')])]));
    const clipboard = copyPolicySubtree(doc, 'a1').node;
    const pasted = pastePolicySubtree(doc, clipboard, 'a');
    expect(pasted.pasted).toBe(true);
    expect(pasted.error).toBeNull();
    const parent = pasted.doc.root?.children[0];
    expect(parent?.children.map((child) => child.id)).toHaveLength(2);
    const newChild = parent?.children[1];
    expect(newChild?.id).not.toBe('a1');
    expect(newChild?.type).toBe('skill');
    // 再次粘贴得到又一个新 id
    const again = pastePolicySubtree(pasted.doc, clipboard, 'a');
    expect(again.nodeId).not.toBe(newChild?.id);
  });

  it('空策略：粘贴的子树成为根', () => {
    const doc = docOf(null);
    const clipboard = node('x', 'sequence', [node('y', 'skill')]);
    const pasted = pastePolicySubtree(doc, clipboard, null);
    expect(pasted.pasted).toBe(true);
    expect(pasted.doc.root?.type).toBe('sequence');
    expect(pasted.doc.root?.children).toHaveLength(1);
    expect(pasted.doc.root?.id).not.toBe('x');
  });

  it('目标判定：叶子/已满修饰器/无选中/空剪贴板都给出原因', () => {
    const doc = docOf(
      node('root', 'sequence', [node('leaf', 'skill'), node('t', 'timeout', [node('x', 'skill')])]),
    );
    expect(policyPasteBlockedReason(doc, node('c', 'skill'), 'leaf')).toContain('不能再加子节点');
    expect(policyPasteBlockedReason(doc, node('c', 'skill'), 't')).toContain('不能再加子节点');
    expect(policyPasteBlockedReason(doc, node('c', 'skill'), null)).toContain('先选择');
    expect(policyPasteBlockedReason(doc, null, 'root')).toContain('剪贴板为空');
    expect(policyPasteBlockedReason(doc, node('c', 'skill'), 'ghost')).toContain('找不到父节点');
    expect(policyPasteBlockedReason(doc, node('c', 'skill'), 'root')).toBeNull();
  });

  it('被拦下时文档引用不变', () => {
    const doc = docOf(node('root', 'sequence', [node('leaf', 'skill')]));
    const blocked = pastePolicySubtree(doc, node('c', 'skill'), 'leaf');
    expect(blocked.pasted).toBe(false);
    expect(blocked.doc).toBe(doc);
    expect(blocked.error).toContain('不能再加子节点');
  });
});
