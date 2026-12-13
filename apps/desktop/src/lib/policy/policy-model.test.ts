import { describe, expect, it } from 'vitest';

import {
  addPolicyNode,
  findPolicyNode,
  flattenPolicy,
  parsePolicyDoc,
  migrateLegacyRoot,
  removePolicyNode,
  reorderPolicyChildren,
  wrapPolicyNode,
  serializePolicyDoc,
  sortPolicySiblings,
  updatePolicyNode,
  validatePolicy,
} from '@/lib/policy/policy-model';
import type { PolicyDoc, PolicyNode } from '@/lib/policy/types';

function node(id: string, type: string, children: PolicyNode[] = []): PolicyNode {
  return { id, type, label: '', claim: [], params: {}, children };
}

function docOf(root: PolicyNode | null): PolicyDoc {
  return { version: 1, name: '', meta: {}, root };
}

describe('策略树解析与序列化（引擎嵌套 schema）', () => {
  it('解析引擎文档：root / name / meta 与节点字段都保留', () => {
    const parsed = parsePolicyDoc({
      version: 1,
      name: '战斗策略',
      meta: { owner: 'qa' },
      root: {
        id: 'root',
        type: 'selector',
        label: '主循环',
        claim: ['input.pointer'],
        children: [
          { id: 'dodge', type: 'skill', params: { action: { type: 'tap', x: 0.5, y: 0.5 } } },
          { id: 'attack', type: 'sequence', children: [] },
        ],
      },
    });
    expect(parsed?.name).toBe('战斗策略');
    expect(parsed?.meta).toEqual({ owner: 'qa' });
    expect(parsed?.root).toMatchObject({
      id: 'root',
      type: 'selector',
      label: '主循环',
      claim: ['input.pointer'],
    });
    expect(parsed?.root?.children.map((item) => item.id)).toEqual(['dodge', 'attack']);
  });

  it('裸节点树（顶层 type）也能读；null / 非对象返回 null', () => {
    const parsed = parsePolicyDoc({ type: 'skill', id: 'root', params: {} });
    expect(parsed?.root?.id).toBe('root');
    expect(parsed?.version).toBe(1);
    expect(parsePolicyDoc(null)).toBeNull();
    expect(parsePolicyDoc('nope')).toBeNull();
  });

  it('序列化与引擎形状一致：叶子不带 children、空 name/label 不落盘', () => {
    const out = serializePolicyDoc(
      docOf(node('root', 'selector', [node('a', 'skill'), node('b', 'sequence', [node('c', 'skill')])])),
    );
    expect(out.version).toBe(1);
    expect(out).not.toHaveProperty('name');
    const root = out.root as Record<string, unknown>;
    expect(root).toMatchObject({ id: 'root', type: 'selector' });
    const children = root.children as Array<Record<string, unknown>>;
    expect(children[0]).not.toHaveProperty('children');
    expect(children[1]).toHaveProperty('children');
    expect(children[1]?.children).toHaveLength(1);
  });
});

describe('策略树增删改', () => {
  it('空策略加节点成为根', () => {
    const result = addPolicyNode(docOf(null), 'sequence');
    expect(result.error).toBeNull();
    expect(result.doc.root?.id).toBe(result.nodeId);
    expect(result.doc.root?.children).toEqual([]);
  });

  it('加子节点：挂到选中的组合节点；选中叶子时报错且文档不变', () => {
    const base = addPolicyNode(docOf(null), 'selector').doc;
    const rootId = base.root?.id ?? '';
    const child = addPolicyNode(base, 'skill', rootId);
    expect(child.error).toBeNull();
    expect(findPolicyNode(child.doc, rootId)?.children).toHaveLength(1);

    const leafId = child.nodeId ?? '';
    const rejected = addPolicyNode(child.doc, 'compare', leafId);
    expect(rejected.nodeId).toBeNull();
    expect(rejected.error).toContain('不能再加子节点');
    expect(rejected.doc).toBe(child.doc);
  });

  it('修饰节点已有 1 个子节点时不能再加', () => {
    const base = docOf(node('root', 'cooldown', [node('inner', 'skill')]));
    const result = addPolicyNode(base, 'skill', 'root');
    expect(result.error).toContain('不能再加子节点');
  });

  it('改类型不清空子树，参数整体替换', () => {
    const base = docOf(node('root', 'sequence', [node('a', 'skill')]));
    const changed = updatePolicyNode(base, 'root', {
      type: 'compare',
      label: '检查',
      params: { key: 'ready', op: 'eq' },
    });
    expect(findPolicyNode(changed, 'root')).toMatchObject({
      type: 'compare',
      label: '检查',
      children: [{ id: 'a' }],
      params: { key: 'ready', op: 'eq' },
    });
  });

  it('删节点连带整棵子树；删根回到空文档', () => {
    const base = docOf(
      node('root', 'selector', [node('b', 'sequence', [node('d', 'skill')]), node('c', 'skill')]),
    );
    const removed = removePolicyNode(base, 'b');
    expect(flattenPolicy(removed).map((row) => row.node.id)).toEqual(['root', 'c']);
    expect(removePolicyNode(base, 'root')).toMatchObject({ root: null });
  });
});

describe('策略树校验（镜像引擎存储层）', () => {
  it('空策略报"先添加根节点"；合法树通过', () => {
    expect(validatePolicy(docOf(null))).toContain('策略树为空：先添加根节点');
    expect(validatePolicy(docOf(node('root', 'selector', [node('a', 'skill')])))).toEqual([]);
  });

  it('组合节点缺子节点 / 修饰节点数量不对 / 叶子带 children', () => {
    expect(
      validatePolicy(docOf(node('root', 'selector'))).some((e) => e.includes('至少需要 1 个子节点')),
    ).toBe(true);
    expect(
      validatePolicy(docOf(node('root', 'timeout', [node('a', 'skill'), node('b', 'skill')]))).some((e) =>
        e.includes('必须恰好有 1 个子节点'),
      ),
    ).toBe(true);
    expect(
      validatePolicy(docOf(node('root', 'compare', [node('a', 'skill')]))).some((e) =>
        e.includes('叶子节点'),
      ),
    ).toBe(true);
  });

  it('未知类型 / 重复 id / 非法 id / version 不对', () => {
    expect(validatePolicy(docOf(node('root', 'if'))).some((e) => e.includes('type 必须是'))).toBe(true);
    const duplicated = docOf(node('root', 'selector', [node('dup', 'skill'), node('dup', 'skill')]));
    expect(validatePolicy(duplicated).some((e) => e.includes('id 重复'))).toBe(true);
    expect(
      validatePolicy(docOf(node('bad id', 'selector', [node('a', 'skill')]))).some((e) =>
        e.includes('id 必须'),
      ),
    ).toBe(true);
    expect(
      validatePolicy({ ...docOf(node('root', 'skill')), version: 2 }).some((e) => e.includes('version')),
    ).toBe(true);
  });

  it('新节点类型结构规则：守卫至少 2 个、随机选择至少 1 个、修饰器恰好 1 个', () => {
    const guard = validatePolicy(
      docOf(node('root', 'guard', [node('cond', 'compare'), node('act', 'skill')])),
    );
    expect(guard).toEqual([]);
    expect(
      validatePolicy(docOf(node('root', 'guard', [node('cond', 'compare')]))).some((e) =>
        e.includes('至少需要 2 个子节点'),
      ),
    ).toBe(true);

    expect(validatePolicy(docOf(node('root', 'random_selector', [node('a', 'skill')])))).toEqual([]);
    expect(
      validatePolicy(docOf(node('root', 'random_selector'))).some((e) => e.includes('至少需要 1 个子节点')),
    ).toBe(true);

    for (const type of ['inverter', 'until', 'delay'] as const) {
      expect(validatePolicy(docOf(node('root', type, [node('a', 'skill')])))).toEqual([]);
      expect(
        validatePolicy(docOf(node('root', type))).some((e) => e.includes('必须恰好有 1 个子节点')),
      ).toBe(true);
      expect(
        validatePolicy(docOf(node('root', type, [node('a', 'skill'), node('b', 'skill')]))).some((e) =>
          e.includes('必须恰好有 1 个子节点'),
        ),
      ).toBe(true);
    }
  });
});

describe('策略树扁平化', () => {
  it('先序深度优先，深度随层级递增', () => {
    const rows = flattenPolicy(
      docOf(node('root', 'selector', [node('a', 'sequence', [node('b', 'skill')]), node('c', 'skill')])),
    );
    expect(rows.map((row) => [row.node.id, row.depth])).toEqual([
      ['root', 0],
      ['a', 1],
      ['b', 2],
      ['c', 1],
    ]);
  });
});

describe('同级顺序 / 优先级', () => {
  it('priority 解析/序列化往返：0 视为缺省不写进文档', () => {
    const parsed = parsePolicyDoc({
      version: 1,
      root: {
        id: 'root',
        type: 'selector',
        children: [
          { id: 'a', type: 'skill', priority: 5, params: { action: { type: 'click', x: 0.5, y: 0.5 } } },
          { id: 'b', type: 'skill', priority: 0, params: { action: { type: 'click', x: 0.5, y: 0.5 } } },
        ],
      },
    });
    expect(parsed?.root?.children[0]?.priority).toBe(5);
    expect(parsed?.root?.children[1]?.priority).toBeUndefined();
    const serialized = serializePolicyDoc(parsed!) as {
      root: { children: Array<{ priority?: number }> };
    };
    expect(serialized.root.children[0]?.priority).toBe(5);
    expect(serialized.root.children[1]?.priority).toBeUndefined();
  });

  it('sortPolicySiblings 按 priority 从大到小稳定排序；guard 条件固定第一', () => {
    const doc = docOf({
      id: 'root',
      type: 'guard',
      label: '守卫',
      claim: [],
      params: {},
      priority: 100,
      children: [
        { id: 'cond', type: 'compare', label: '', claim: [], params: {}, children: [] },
        { id: 'low', type: 'skill', label: '', claim: [], params: {}, priority: -1, children: [] },
        { id: 'high', type: 'skill', label: '', claim: [], params: {}, priority: 9, children: [] },
        { id: 'mid', type: 'skill', label: '', claim: [], params: {}, children: [] },
      ],
    });
    const sorted = sortPolicySiblings(doc);
    expect(sorted.root?.children.map((child) => child.id)).toEqual(['cond', 'high', 'mid', 'low']);
  });

  it('更新 priority 写回节点；设为 0 移除字段', () => {
    const doc = docOf({
      id: 'root',
      type: 'selector',
      label: '',
      claim: [],
      params: {},
      children: [{ id: 'child', type: 'skill', label: '', claim: [], params: {}, children: [] }],
    });
    const withPriority = updatePolicyNode(doc, 'child', { priority: 7 });
    expect(findPolicyNode(withPriority, 'child')?.priority).toBe(7);
    const cleared = updatePolicyNode(withPriority, 'child', { priority: 0 });
    expect(findPolicyNode(cleared, 'child')?.priority).toBeUndefined();
  });
});

describe('Root 迁移', () => {
  it('旧文档根是选择器：自动包一层 Root，并避免 id 重复', () => {
    const legacy = docOf({
      id: 'p_root',
      type: 'selector',
      label: '主循环',
      claim: [],
      params: {},
      children: [node('p_hit', 'skill')],
    });
    const migrated = migrateLegacyRoot(legacy);
    expect(migrated.migrated).toBe(true);
    expect(migrated.doc.root?.id).toBe('p_root');
    expect(migrated.doc.root?.type).toBe('root');
    expect(migrated.doc.root?.children[0]?.id).toBe('p_root_fallback');
    expect(migrated.doc.root?.children[0]?.type).toBe('selector');
    // 再迁移一次是幂等的
    expect(migrateLegacyRoot(migrated.doc).migrated).toBe(false);
  });

  it('根不是 p_root 时保留旧根 id；空文档不迁移', () => {
    const legacy = docOf({
      id: 'root',
      type: 'sequence',
      label: '旧根',
      claim: [],
      params: {},
      children: [],
    });
    const migrated = migrateLegacyRoot(legacy);
    expect(migrated.doc.root?.children[0]?.id).toBe('root');
    expect(migrateLegacyRoot(docOf(null)).migrated).toBe(false);
  });

  it('Root 最多 1 个子节点（validatePolicy 报错）', () => {
    const bad = docOf({
      id: 'p_root',
      type: 'root',
      label: '根',
      claim: [],
      params: {},
      children: [node('p_a', 'sequence'), node('p_b', 'sequence')],
    });
    expect(validatePolicy(bad).join('\n')).toContain('最多 1 个子节点');
  });
});


describe('按左右位置重排同级（左边先执行）', () => {
  const selector = (children: PolicyNode[]): PolicyDoc =>
    docOf({
      id: 'p_root',
      type: 'selector',
      label: '优先选择',
      claim: [],
      params: {},
      children,
    });

  it('按给定顺序重排；顺序没变时不产生修改', () => {
    const doc = selector([node('a', 'skill'), node('b', 'skill'), node('c', 'skill')]);
    const moved = reorderPolicyChildren(doc, 'p_root', ['c', 'a', 'b']);
    expect(moved.moved).toBe(true);
    expect(moved.doc.root?.children.map((child) => child.id)).toEqual(['c', 'a', 'b']);
    expect(reorderPolicyChildren(moved.doc, 'p_root', ['c', 'a', 'b']).moved).toBe(false);
  });

  it('设过优先级时写成显式优先级，保证顺序不被还原', () => {
    const doc = selector([
      { ...node('a', 'skill'), priority: 1 },
      { ...node('b', 'skill'), priority: 5 },
    ]);
    const moved = reorderPolicyChildren(doc, 'p_root', ['b', 'a']);
    const children = moved.doc.root?.children ?? [];
    expect(children.map((child) => child.id)).toEqual(['b', 'a']);
    expect(children.map((child) => child.priority)).toEqual([2, 1]);
    expect(sortPolicySiblings(moved.doc).root?.children.map((child) => child.id)).toEqual(['b', 'a']);
  });

  it('顺序列表和子节点对不上时拒绝', () => {
    const doc = selector([node('a', 'skill')]);
    expect(reorderPolicyChildren(doc, 'p_root', ['a', 'b']).error).toContain('对不上');
  });
});

describe('空装饰节点包住目标节点', () => {
  function sequenceDoc(): PolicyDoc {
    return docOf({
      id: 'p_root',
      type: 'sequence',
      label: '',
      claim: [],
      params: {},
      children: [node('p_cond', 'compare'), node('p_inv', 'inverter'), node('p_act', 'skill')],
    });
  }

  it('把目标节点包成装饰节点的子节点，并在原位置替换', () => {
    const result = wrapPolicyNode(sequenceDoc(), 'p_inv', 'p_cond');
    expect(result.moved).toBe(true);
    const children = result.doc.root?.children ?? [];
    expect(children.map((child) => child.id)).toEqual(['p_inv', 'p_act']);
    expect(children[0]?.children.map((child) => child.id)).toEqual(['p_cond']);
  });

  it('装饰节点已有子节点 / 目标不是节点 → 拒绝', () => {
    const withChild = docOf(
      node('p_root', 'sequence', [node('p_inv', 'inverter', [node('p_cond', 'compare')]), node('p_act', 'skill')]),
    );
    expect(wrapPolicyNode(withChild, 'p_inv', 'p_act').error).toContain('已经有子节点');
    expect(wrapPolicyNode(sequenceDoc(), 'p_act', 'p_cond').error).toContain('只有装饰节点');
  });

  it('不能包住根节点', () => {
    const doc = sequenceDoc();
    expect(wrapPolicyNode(doc, 'p_inv', 'p_root').error).toContain('根节点不能被包');
  });
});
