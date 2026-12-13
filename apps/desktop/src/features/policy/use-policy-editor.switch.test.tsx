/**
 * 切换工作流（workflowRoot 变化）时的状态隔离回归：
 * 在 A 里编辑/有草稿，切到 B，页面必须是 B 自己的树，不能被 A 的文档或草稿污染；
 * 切回 A 时 A 的编辑还要在。真实引擎行为用 policyGet/policySave 的 mock 模拟。
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/policy/policy-rpc', () => ({
  policyGet: vi.fn(),
  policySave: vi.fn(),
}));

import { policyGet, policySave } from '@/lib/policy/policy-rpc';

import { usePolicyEditor } from './use-policy-editor';

const getMock = vi.mocked(policyGet);
const saveMock = vi.mocked(policySave);

function treeOf(label: string, childType: string, childId: string): Record<string, unknown> {
  return {
    version: 1,
    name: label,
    meta: {},
    root: {
      id: 'p_root',
      type: 'root',
      label: '根',
      claim: [],
      params: {},
      children: [
        {
          id: 'p_root_fallback',
          type: 'selector',
          label,
          claim: [],
          params: {},
          children: [{ id: childId, type: childType, label: childId, claim: [], params: {}, children: [] }],
        },
      ],
    },
  };
}

const DOC_A = treeOf('A 的树', 'skill', 'p_a_child');
const DOC_B = treeOf('B 的树', 'compare', 'p_b_child');

let storedA: unknown = DOC_A;
let storedB: unknown = DOC_B;

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  storedA = DOC_A;
  storedB = DOC_B;
  getMock.mockImplementation((workflowRoot?: string) =>
    Promise.resolve({
      exists: true,
      path: `${workflowRoot}/policy.json`,
      policy: workflowRoot === '/wf-a' ? storedA : storedB,
    }),
  );
  saveMock.mockImplementation((payload, workflowRoot) => {
    if (workflowRoot === '/wf-a') storedA = payload;
    if (workflowRoot === '/wf-b') storedB = payload;
    return Promise.resolve({ ok: true, path: '/wf/policy.json', policy: payload });
  });
});

describe('切换工作流的状态隔离', () => {
  it('在 A 有未保存改动时切到 B：B 显示自己的树，不被 A 草稿污染', async () => {
    const { result, rerender } = renderHook(({ root }: { root: string }) => usePolicyEditor(root), {
      initialProps: { root: '/wf-a' },
    });
    await waitFor(() => expect(result.current.loadState).toBe('ready'));
    // 制造未保存改动（300ms 自动保存还没触发就切走）
    act(() => result.current.addNode('sequence'));

    rerender({ root: '/wf-b' });
    await waitFor(() => expect(result.current.loadState).toBe('ready'));
    await waitFor(() => expect(result.current.doc.name).toBe('B 的树'));

    // B 的树里不能出现 A 才有的 sequence 节点
    const types: string[] = [];
    const walk = (node: { type: string; children: Array<{ type: string; children: unknown[] }> } | null): void => {
      if (!node) return;
      types.push(node.type);
      for (const child of node.children) {
        walk(child as never);
      }
    };
    walk(result.current.doc.root as never);
    expect(types).not.toContain('sequence');
    expect(result.current.doc.root?.children[0]?.children[0]?.id).toBe('p_b_child');
  });

  it('切回 A：A 的编辑仍在（草稿恢复）', async () => {
    const { result, rerender } = renderHook(({ root }: { root: string }) => usePolicyEditor(root), {
      initialProps: { root: '/wf-a' },
    });
    await waitFor(() => expect(result.current.loadState).toBe('ready'));
    act(() => result.current.addNode('sequence'));
    const editedCount = result.current.doc.root?.children[0]?.children.length;
    expect(editedCount).toBe(2);

    rerender({ root: '/wf-b' });
    await waitFor(() => expect(result.current.doc.name).toBe('B 的树'));

    rerender({ root: '/wf-a' });
    await waitFor(() => expect(result.current.doc.name).toBe('A 的树'));
    expect(result.current.doc.root?.children[0]?.children.length).toBe(editedCount);
  });
});
