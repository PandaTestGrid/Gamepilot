import { describe, expect, it } from 'vitest';

import {
  blackboardKeyForRecognizer,
  findPolicyNode,
  formatPolicyValue,
  listPolicyParentOptions,
  movePolicyNode,
  parseBlackboardKey,
  parsePolicyValue,
  policyMoveCapabilities,
  policyReparentBlockedReason,
  reparentPolicyNode,
  validatePolicy,
  asPolicyRecord,
} from '@/lib/policy/policy-model';
import type { PolicyDoc, PolicyNode } from '@/lib/policy/types';

function node(id: string, type: string, children: PolicyNode[] = []): PolicyNode {
  return { id, type, label: '', claim: [], params: {}, children };
}

function docOf(root: PolicyNode | null): PolicyDoc {
  return { version: 1, name: '', meta: {}, root };
}

function childIds(doc: PolicyDoc, parentId: string): string[] {
  return (findPolicyNode(doc, parentId)?.children ?? []).map((child) => child.id);
}

describe('策略树排序：兄弟上移 / 下移', () => {
  it('上移/下移只交换相邻两项，其它节点与文档其余字段不动', () => {
    const doc: PolicyDoc = {
      ...docOf(node('root', 'sequence', [node('a', 'skill'), node('b', 'skill'), node('c', 'skill')])),
      name: '战斗',
    };
    const up = movePolicyNode(doc, 'b', 'up');
    expect(up.moved).toBe(true);
    expect(up.error).toBeNull();
    expect(childIds(up.doc, 'root')).toEqual(['b', 'a', 'c']);
    expect(up.doc.name).toBe('战斗');

    const down = movePolicyNode(up.doc, 'b', 'down');
    expect(childIds(down.doc, 'root')).toEqual(['a', 'b', 'c']);
  });

  it('边界：第一个不能再上移、最后一个不能再下移；被挡住时返回原文档', () => {
    const doc = docOf(node('root', 'sequence', [node('a', 'skill'), node('b', 'skill')]));
    const up = movePolicyNode(doc, 'a', 'up');
    expect(up.moved).toBe(false);
    expect(up.error).toContain('第一个');
    expect(up.doc).toBe(doc);

    const down = movePolicyNode(doc, 'b', 'down');
    expect(down.moved).toBe(false);
    expect(down.error).toContain('最后一个');
  });

  it('根节点没有同级；空树 / 找不到的 id 都返回原因', () => {
    const doc = docOf(node('root', 'sequence', [node('a', 'skill')]));
    expect(movePolicyNode(doc, 'root', 'up').error).toContain('根节点');
    expect(movePolicyNode(docOf(null), 'a', 'up').error).toContain('为空');
    expect(movePolicyNode(doc, 'ghost', 'down').error).toContain('找不到节点');
  });

  it('移动后仍是合法策略树', () => {
    const doc = docOf(node('root', 'sequence', [node('a', 'skill'), node('b', 'skill')]));
    expect(validatePolicy(movePolicyNode(doc, 'b', 'up').doc)).toEqual([]);
  });

  it('capabilities 与位置一致', () => {
    const doc = docOf(node('root', 'sequence', [node('a', 'skill'), node('b', 'skill'), node('c', 'skill')]));
    expect(policyMoveCapabilities(doc, 'a')).toEqual({ canMoveUp: false, canMoveDown: true });
    expect(policyMoveCapabilities(doc, 'b')).toEqual({ canMoveUp: true, canMoveDown: true });
    expect(policyMoveCapabilities(doc, 'c')).toEqual({ canMoveUp: true, canMoveDown: false });
    expect(policyMoveCapabilities(doc, 'root')).toEqual({ canMoveUp: false, canMoveDown: false });
    expect(policyMoveCapabilities(doc, null)).toEqual({ canMoveUp: false, canMoveDown: false });
  });
});

describe('策略树换父节点', () => {
  it('换父：从旧父节点摘掉、追加到新父节点末尾，子树跟着走', () => {
    const doc = docOf(
      node('root', 'sequence', [
        node('a', 'sequence', [node('a1', 'skill'), node('a2', 'skill')]),
        node('b', 'skill'),
        node('c', 'sequence', [node('c1', 'skill')]),
      ]),
    );
    const moved = reparentPolicyNode(doc, 'c', 'a');
    expect(moved.moved).toBe(true);
    expect(moved.error).toBeNull();
    expect(childIds(moved.doc, 'root')).toEqual(['a', 'b']);
    expect(childIds(moved.doc, 'a')).toEqual(['a1', 'a2', 'c']);
    expect(childIds(moved.doc, 'c')).toEqual(['c1']);
    expect(validatePolicy(moved.doc)).toEqual([]);
  });

  it('已经在目标父节点下：不产生修改，也不算失败', () => {
    const doc = docOf(node('root', 'sequence', [node('a', 'sequence', [node('a1', 'skill')]), node('b', 'skill')]));
    const same = reparentPolicyNode(doc, 'a1', 'a');
    expect(same.moved).toBe(false);
    expect(same.error).toBeNull();
    expect(same.doc).toBe(doc);
  });

  it('无环：不能移到自己的子树里；不能移到自己下面', () => {
    const doc = docOf(
      node('root', 'sequence', [
        node('a', 'sequence', [node('a1', 'sequence', [node('a1x', 'skill')])]),
        node('b', 'skill'),
      ]),
    );
    expect(reparentPolicyNode(doc, 'a', 'a').error).toContain('自己下面');
    expect(reparentPolicyNode(doc, 'a', 'a1').error).toContain('成环');
    expect(reparentPolicyNode(doc, 'a', 'a1x').error).toContain('成环');
  });

  it('叶子不能再收子节点；已有子节点的修饰节点也不行', () => {
    const doc = docOf(
      node('root', 'sequence', [
        node('t', 'timeout', [node('x', 'skill')]),
        node('a', 'sequence', [node('a1', 'skill'), node('a2', 'skill')]),
        node('b', 'skill'),
      ]),
    );
    // t 是修饰节点且已满
    expect(reparentPolicyNode(doc, 'b', 't').error).toContain('不能再加子节点');
    // b1 是叶子（skill）：目标必须是组合/空修饰节点
    expect(reparentPolicyNode(doc, 'a1', 'b').error).toContain('不能再加子节点');
  });

  it('旧父节点不能被掏空（组合/修饰节点都要求至少 1 个子节点）', () => {
    const doc = docOf(
      node('root', 'sequence', [
        node('p', 'sequence', [node('x', 'skill')]),
        node('q', 'sequence', [node('y', 'skill'), node('z', 'skill')]),
      ]),
    );
    const emptied = reparentPolicyNode(doc, 'x', 'q');
    expect(emptied.moved).toBe(false);
    expect(emptied.error).toContain('至少要保留 1 个子节点');

    const decorator = docOf(
      node('root', 'sequence', [
        node('t', 'timeout', [node('x', 'skill')]),
        node('q', 'sequence', [node('y', 'skill'), node('z', 'skill')]),
      ]),
    );
    expect(reparentPolicyNode(decorator, 'x', 'q').error).toContain('至少要保留 1 个子节点');
  });

  it('根节点不能换父；目标不存在 / 空树都给出原因', () => {
    const doc = docOf(node('root', 'sequence', [node('a', 'skill')]));
    expect(reparentPolicyNode(doc, 'root', 'a').error).toContain('根节点不能换父节点');
    expect(reparentPolicyNode(doc, 'a', 'ghost').error).toContain('找不到父节点');
    expect(reparentPolicyNode(docOf(null), 'a', 'root').error).toContain('为空');
  });
});

describe('拖拽换父节点目标判定（画布高亮用）', () => {
  const doc = docOf(
    node('root', 'sequence', [
      node('a', 'sequence', [node('a1', 'sequence', [node('a1x', 'skill')])]),
      node('leaf', 'skill'),
      node('t', 'timeout', [node('x', 'skill')]),
      node('q', 'sequence', [node('y', 'skill'), node('z', 'skill')]),
    ]),
  );

  it('可接收子节点的目标放行；当前父节点算合法空操作', () => {
    expect(policyReparentBlockedReason(doc, 'leaf', 'q')).toBeNull();
    expect(policyReparentBlockedReason(doc, 'y', 'root')).toBeNull();
    expect(policyReparentBlockedReason(doc, 'leaf', 'root')).toBeNull();
    expect(policyReparentBlockedReason(doc, 'a1', 'a')).toBeNull();
  });

  it('非法目标给出原因：自己/子树/叶子/已满修饰器/旧父被掏空/根', () => {
    expect(policyReparentBlockedReason(doc, 'a', 'a')).toContain('自己下面');
    expect(policyReparentBlockedReason(doc, 'a', 'a1')).toContain('成环');
    expect(policyReparentBlockedReason(doc, 'leaf', 't')).toContain('不能再加子节点');
    expect(policyReparentBlockedReason(doc, 'leaf', 'a1x')).toContain('不能再加子节点');
    expect(policyReparentBlockedReason(doc, 'y', 'leaf')).toContain('不能再加子节点');
    expect(policyReparentBlockedReason(doc, 'a1', 'q')).toContain('至少要保留 1 个子节点');
    expect(policyReparentBlockedReason(doc, 'root', 'a')).toContain('根节点不能换父节点');
    expect(policyReparentBlockedReason(doc, 'leaf', 'ghost')).toContain('找不到父节点');
  });

  it('守卫至少要保留 2 个子节点：挪走一个都会被拦下', () => {
    const guardDoc = docOf(
      node('root', 'sequence', [
        node('g', 'guard', [node('cond', 'compare'), node('act', 'skill'), node('extra', 'skill')]),
        node('q', 'sequence', [node('y', 'skill'), node('z', 'skill')]),
      ]),
    );
    // 3 个孩子挪走 1 个还剩 2 个 = 下限，合法
    expect(policyReparentBlockedReason(guardDoc, 'extra', 'q')).toBeNull();
    // 2 个孩子再挪走 1 个就不合法
    const tight = docOf(
      node('root', 'sequence', [
        node('g', 'guard', [node('cond', 'compare'), node('act', 'skill')]),
        node('q', 'sequence', [node('y', 'skill'), node('z', 'skill')]),
      ]),
    );
    expect(policyReparentBlockedReason(tight, 'act', 'q')).toContain('至少要保留 2 个子节点');
  });
});

describe('换父节点候选（父节点下拉）', () => {
  const doc = docOf(
    node('root', 'sequence', [
      node('a', 'sequence', [node('a1', 'sequence', [node('a1x', 'skill')])]),
      node('b', 'skill'),
      node('t', 'timeout', [node('x', 'skill')]),
    ]),
  );

  it('含当前父节点（current），排除叶子与已满的修饰节点', () => {
    const options = listPolicyParentOptions(doc, 'b');
    // root（当前父）/ a / a1 都能收子节点；b 自己是叶子不能当父节点，t 已满被排除
    expect(options.map((item) => item.id)).toEqual(['root', 'a', 'a1']);
    expect(options.find((item) => item.id === 'root')?.current).toBe(true);
    expect(options.find((item) => item.id === 'a')?.current).toBe(false);
    expect(options.some((item) => item.id === 't')).toBe(false);
  });

  it('排除自己和自己的子树（否则下拉里能选出环）', () => {
    const options = listPolicyParentOptions(doc, 'a');
    expect(options.map((item) => item.id)).toEqual(['root']);
    expect(options[0]?.current).toBe(true);
    expect(options.some((item) => item.id === 'a1' || item.id === 'a1x')).toBe(false);
  });

  it('根节点没有候选；深度用于缩进', () => {
    expect(listPolicyParentOptions(doc, 'root')).toEqual([]);
    const options = listPolicyParentOptions(doc, 'a1x');
    expect(options.map((item) => [item.id, item.depth])).toEqual([
      ['root', 0],
      ['a', 1],
      ['a1', 2],
    ]);
    expect(options.find((item) => item.id === 'a1')?.current).toBe(true);
  });
});

describe('比较 / 技能参数词表（纯函数）', () => {
  it('黑板键拆解：识别到 / 分数 / 自定义', () => {
    expect(parseBlackboardKey('detections.金币')).toEqual({ channel: 'detections', label: '金币' });
    expect(parseBlackboardKey('scores.血条.x')).toEqual({ channel: 'scores', label: '血条.x' });
    expect(parseBlackboardKey(' hp ')).toEqual({ channel: 'custom', label: '' });
    expect(parseBlackboardKey('')).toEqual({ channel: 'custom', label: '' });
    expect(parseBlackboardKey(undefined)).toEqual({ channel: 'custom', label: '' });
  });

  it('识别器 → 黑板键（去空白）', () => {
    expect(blackboardKeyForRecognizer('detections', ' 金币 ')).toBe('detections.金币');
    expect(blackboardKeyForRecognizer('scores', '血条')).toBe('scores.血条');
  });

  it('值文本 ↔ 参数值：数字/布尔按字面量，其余当字符串', () => {
    expect(parsePolicyValue('12')).toBe(12);
    expect(parsePolicyValue(' 1.5 ')).toBe(1.5);
    expect(parsePolicyValue('true')).toBe(true);
    expect(parsePolicyValue('false')).toBe(false);
    expect(parsePolicyValue('abc')).toBe('abc');
    expect(parsePolicyValue('')).toBe('');
    expect(formatPolicyValue(3)).toBe('3');
    expect(formatPolicyValue(false)).toBe('false');
    expect(formatPolicyValue('x')).toBe('x');
    expect(formatPolicyValue({ a: 1 })).toBe('{"a":1}');
    expect(formatPolicyValue(null)).toBe('');
  });

  it('asPolicyRecord：对象才收，数组/null 返回 null', () => {
    expect(asPolicyRecord({ a: 1 })).toEqual({ a: 1 });
    expect(asPolicyRecord([1])).toBeNull();
    expect(asPolicyRecord(null)).toBeNull();
    expect(asPolicyRecord('x')).toBeNull();
  });
});
