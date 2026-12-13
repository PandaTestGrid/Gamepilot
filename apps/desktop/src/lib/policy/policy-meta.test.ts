import { describe, expect, it } from 'vitest';

import {
  canAcceptChild,
  createDefaultPolicyRoot,
  createPolicyNode,
  DEFAULT_POLICY_ROOT_ID,
  defaultPolicyDoc,
  isPristinePolicyRoot,
  POLICY_NODE_GROUPS,
  POLICY_TYPE_LIST,
  policyChildBounds,
  policyTypeMeta,
} from '@/lib/policy/policy-meta';

const NEW_TYPES = ['random_selector', 'guard', 'delay', 'until', 'inverter'] as const;

describe('策略节点目录（新节点类型）', () => {
  it('14 种类型都在目录里，Root 不进左栏，分组为 控制节点 / 修饰节点 / 叶子节点', () => {
    expect(POLICY_TYPE_LIST.map((item) => item.type)).toHaveLength(14);
    expect(POLICY_TYPE_LIST[0]?.type).toBe('root');
    expect(POLICY_NODE_GROUPS.some((group) => group.items.some((item) => item.type === 'root'))).toBe(false);
    const groups = Object.fromEntries(POLICY_NODE_GROUPS.map((group) => [group.label, group.items.map((item) => item.type)]));
    expect(groups['控制节点']).toEqual(['sequence', 'selector', 'random_selector', 'parallel', 'guard']);
    expect(groups['修饰节点']).toEqual(['retry', 'timeout', 'cooldown', 'delay', 'until', 'inverter']);
    expect(groups['叶子节点']).toEqual(['compare', 'skill']);
  });

  it('默认根节点：Root → 空选择器（和流程默认有启动器一致）', () => {
    const doc = defaultPolicyDoc();
    expect(doc.root?.id).toBe(DEFAULT_POLICY_ROOT_ID);
    expect(doc.root?.type).toBe('root');
    expect(doc.root?.label).toBe('根');
    expect(doc.root?.children).toHaveLength(1);
    expect(doc.root?.children[0]?.type).toBe('selector');
    expect(doc.root?.children[0]?.children).toEqual([]);
    expect(isPristinePolicyRoot(doc.root)).toBe(true);
    expect(isPristinePolicyRoot(createDefaultPolicyRoot())).toBe(true);

    // 顶层选择器加过子节点：不再算"原样默认树"
    const pristine = createDefaultPolicyRoot();
    const top = pristine.children[0];
    expect(
      isPristinePolicyRoot({ ...pristine, children: [{ ...top!, children: [createPolicyNode('skill')] }] }),
    ).toBe(false);
    expect(isPristinePolicyRoot(null)).toBe(false);
  });

  it.each(NEW_TYPES)('%s 的 kind / 标签 / 默认参数', (type) => {
    const meta = policyTypeMeta(type);
    expect(meta.type).toBe(type);
    expect(meta.label.length).toBeGreaterThan(0);
    expect(meta.defaultLabel.length).toBeGreaterThan(0);

    if (type === 'random_selector' || type === 'guard') {
      expect(meta.kind).toBe('composite');
      expect(meta.defaultParams).toEqual({});
    } else {
      expect(meta.kind).toBe('decorator');
    }
    if (type === 'delay') {
      expect(meta.defaultParams).toEqual({ seconds: 1 });
    } else if (type === 'until') {
      expect(meta.defaultParams).toEqual({ max_iterations: 0 });
    } else if (type === 'inverter') {
      expect(meta.defaultParams).toEqual({});
    }
  });

  it('子节点数量规则：守卫至少 2 个；修饰器恰好 1 个；叶子 0 个', () => {
    expect(policyChildBounds('random_selector')).toMatchObject({ min: 1, max: Infinity });
    expect(policyChildBounds('guard')).toMatchObject({ min: 2, max: Infinity });
    expect(policyChildBounds('inverter')).toEqual({ min: 1, max: 1 });
    expect(policyChildBounds('until')).toEqual({ min: 1, max: 1 });
    expect(policyChildBounds('delay')).toEqual({ min: 1, max: 1 });
    expect(policyChildBounds('compare')).toEqual({ min: 0, max: 0 });
    expect(policyChildBounds('root')).toEqual({ min: 1, max: 1 });

    expect(canAcceptChild('guard', 0)).toBe(true);
    expect(canAcceptChild('random_selector', 3)).toBe(true);
    expect(canAcceptChild('inverter', 0)).toBe(true);
    expect(canAcceptChild('inverter', 1)).toBe(false);
    expect(canAcceptChild('delay', 1)).toBe(false);
    expect(canAcceptChild('skill', 0)).toBe(false);
    expect(canAcceptChild('root', 0)).toBe(true);
    expect(canAcceptChild('root', 1)).toBe(false);
  });

  it('createPolicyNode 深拷贝默认参数（多节点不共享数组/对象）', () => {
    const first = createPolicyNode('compare');
    const second = createPolicyNode('compare');
    expect(first.params).not.toBe(second.params);
    expect(first.params.items).not.toBe(second.params.items);
    expect(first.id).not.toBe(second.id);
    expect(first.id.startsWith('p_')).toBe(true);

    const until = createPolicyNode('until');
    expect(until.params).toEqual({ max_iterations: 0 });
    expect(until.type).toBe('until');
  });
});
