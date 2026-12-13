/**
 * 策略编辑器实时保存（和工作流同款：直接写盘，没有本地草稿）：
 * - 结构没搭完也立刻写 policy.json，重开后保持；
 * - 保存失败只在界面报错（toast），不写草稿、不偷偷覆盖；刷新后以磁盘为准。
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/policy/policy-rpc', () => ({
  policyGet: vi.fn(),
  policySave: vi.fn(),
}));

import { policyGet, policySave } from '@/lib/policy/policy-rpc';

import { usePolicyEditor } from './use-policy-editor';

interface TestNode {
  id: string;
  type: string;
  label: string;
  claim: never[];
  params: Record<string, unknown>;
  children: TestNode[];
}

function skill(id: string): TestNode {
  return {
    id,
    type: 'skill',
    label: '动作',
    claim: [],
    params: { action: { type: 'click', target: '按钮' } },
    children: [],
  };
}

function docWith(children: TestNode[]): Record<string, unknown> {
  return {
    version: 1,
    name: '',
    meta: {},
    root: {
      id: 'p_root',
      type: 'selector',
      label: '根节点',
      claim: [],
      params: {},
      children,
    },
  };
}

/** 模拟引擎：get 返回上一次 save 的文档（相当于实时落盘后重新打开）。 */
function wireEngine(initial: unknown): () => unknown {
  let stored: unknown = initial;
  vi.mocked(policyGet).mockImplementation(() =>
    Promise.resolve({ exists: stored !== null, path: '/wf/policy.json', policy: stored }),
  );
  vi.mocked(policySave).mockImplementation((payload) => {
    stored = payload;
    return Promise.resolve({ ok: true, path: '/wf/policy.json', policy: payload });
  });
  return () => stored;
}

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe('策略编辑器实时保存（直接写盘，无草稿）', () => {
  it('新增了还没配子节点的组合节点：立刻写盘，重开后节点还在', async () => {
    const stored = wireEngine(null);
    const first = renderHook(() => usePolicyEditor('/wf-rt-add'));
    await waitFor(() => expect(first.result.current.loadState).toBe('ready'));

    act(() => first.result.current.addNode('sequence'));
    expect(first.result.current.doc.root?.children).toHaveLength(1);
    expect(first.result.current.doc.root?.children[0]?.type).toBe('selector');
    expect(first.result.current.doc.root?.children[0]?.children[0]?.type).toBe('sequence');
    await waitFor(() => expect(vi.mocked(policySave)).toHaveBeenCalled(), { timeout: 3000 });
    expect(stored()).not.toBeNull();
    expect(first.result.current.error).toBeNull();

    first.unmount();

    const second = renderHook(() => usePolicyEditor('/wf-rt-add'));
    await waitFor(() => expect(second.result.current.loadState).toBe('ready'));
    expect(second.result.current.doc.root?.children).toHaveLength(1);
    expect(second.result.current.doc.root?.children[0]?.children[0]?.type).toBe('sequence');
  });

  it('删掉必填子节点（树暂时不合法）：立刻写盘，重开后删除不会回滚', async () => {
    const child = skill('p_skill_a');
    const stored = wireEngine(docWith([child]));
    const first = renderHook(() => usePolicyEditor('/wf-rt-delete'));
    await waitFor(() => expect(first.result.current.loadState).toBe('ready'));

    act(() => first.result.current.removeNode(child.id));
    expect(first.result.current.doc.root?.children[0]?.children).toHaveLength(0);
    await waitFor(() => expect(vi.mocked(policySave)).toHaveBeenCalled(), { timeout: 3000 });
    const saved = stored() as { root: { type: string; children: Array<{ children: unknown[] }> } };
    expect(saved.root.type).toBe('root');
    expect(saved.root.children[0]?.children).toHaveLength(0);
    expect(first.result.current.error).toBeNull();

    first.unmount();

    const second = renderHook(() => usePolicyEditor('/wf-rt-delete'));
    await waitFor(() => expect(second.result.current.loadState).toBe('ready'));
    expect(second.result.current.doc.root?.children[0]?.children).toHaveLength(0);
  });

  it('保存失败：只报错，不写本地草稿；重开以磁盘为准', async () => {
    vi.mocked(policyGet).mockResolvedValue({
      exists: true,
      path: '/wf/policy.json',
      policy: docWith([skill('p_skill_a'), skill('p_skill_b')]),
    });
    vi.mocked(policySave).mockRejectedValue(new Error('磁盘不可写'));

    const first = renderHook(() => usePolicyEditor('/wf-rt-fail'));
    await waitFor(() => expect(first.result.current.loadState).toBe('ready'));
    act(() => first.result.current.removeNode('p_skill_a'));
    await waitFor(() => expect((first.result.current.error ?? '')).toContain('磁盘不可写'), {
      timeout: 3000,
    });
    // 没有草稿兜底（与工作流一致）
    const keys = Object.keys(window.localStorage);
    expect(keys.some((key) => key.includes('policy-draft'))).toBe(false);
    first.unmount();

    // 引擎仍是旧文件：刷新后显示磁盘上的版本（失败时未落盘的改动不保留）
    const second = renderHook(() => usePolicyEditor('/wf-rt-fail'));
    await waitFor(() => expect(second.result.current.loadState).toBe('ready'));
    expect(second.result.current.doc.root?.children[0]?.children).toHaveLength(2);
  });
});


describe('拖动后按左右位置排序', () => {
  it('reorderChildren：按传入顺序重排同级并立即写盘', async () => {
    const stored = wireEngine(docWith([skill('p_a'), skill('p_b')]));
    const view = renderHook(() => usePolicyEditor('/wf-rt-reorder'));
    await waitFor(() => expect(view.result.current.loadState).toBe('ready'));

    act(() => view.result.current.reorderChildren('p_root_fallback', ['p_b', 'p_a']));
    expect(view.result.current.doc.root?.children[0]?.children.map((child) => child.id)).toEqual([
      'p_b',
      'p_a',
    ]);
    await waitFor(
      () => {
        const saved = stored() as { root: { children: Array<{ children: Array<{ id: string }> }> } };
        expect(saved.root.children[0]?.children.map((child) => child.id)).toEqual(['p_b', 'p_a']);
      },
      { timeout: 3000 },
    );
  });
});

describe('装饰节点包装', () => {
  it('wrapNode：把目标包进空装饰节点并立即写盘', async () => {
    const stored = wireEngine(docWith([skill('p_a'), skill('p_b')]));
    const view = renderHook(() => usePolicyEditor('/wf-rt-wrap'));
    await waitFor(() => expect(view.result.current.loadState).toBe('ready'));

    // 先加一个空装饰节点（inverter），再把 p_a 包进去
    act(() => view.result.current.addChildNode('p_root_fallback', 'inverter'));
    const inverterId = view.result.current.doc.root?.children[0]?.children.find((child) => child.type === 'inverter')?.id;
    expect(inverterId).toBeTruthy();
    act(() => view.result.current.wrapNode(inverterId!, 'p_a'));

    const children = view.result.current.doc.root?.children[0]?.children ?? [];
    const wrapper = children.find((child) => child.id === inverterId);
    expect(wrapper?.children.map((child) => child.id)).toEqual(['p_a']);
    await waitFor(
      () => {
        const saved = stored() as { root: { children: Array<{ children: Array<{ id: string; children: Array<{ id: string }> }> }> } };
        const savedChildren = saved.root.children[0]?.children ?? [];
        expect(savedChildren.find((child) => child.id === inverterId)?.children.map((c) => c.id)).toEqual(['p_a']);
      },
      { timeout: 3000 },
    );
  });
});
