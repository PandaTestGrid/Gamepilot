import { describe, expect, it, vi } from 'vitest';

import {
  buildPolicyNodeMenu,
  type PolicyMenuHandlers,
  type PolicyMenuItem,
} from '@/features/policy/policy-context-menu';
import type { PolicyDoc, PolicyNode } from '@/lib/policy/types';

function node(id: string, type: string, children: PolicyNode[] = []): PolicyNode {
  return { id, type, label: id, claim: [], params: {}, children };
}

function docOf(root: PolicyNode | null): PolicyDoc {
  return { version: 1, name: '', meta: {}, root };
}

function handlers(): PolicyMenuHandlers {
  return {
    addChild: vi.fn(),
    copy: vi.fn(),
    paste: vi.fn(),
    toggleCollapse: vi.fn(),
    remove: vi.fn(),
  };
}

function findItem(items: readonly PolicyMenuItem[], key: string): PolicyMenuItem | undefined {
  return items.find((item) => item.key === key);
}

describe('策略节点右键菜单（纯逻辑）', () => {
  it('组合节点：可添加子节点，按左栏三组列出并带分隔线', () => {
    const menu = buildPolicyNodeMenu(
      { doc: docOf(node('root', 'selector', [node('leaf', 'skill')])), nodeId: 'root', clipboardAvailable: false, collapsed: false },
      handlers(),
    );
    expect(menu.map((item) => item.key)).toEqual(['add', 'copy', 'paste', 'collapse', 'delete']);
    const add = findItem(menu, 'add');
    expect(add?.disabled).toBeFalsy();
    expect(add?.submenu?.map((item) => item.label)).toHaveLength(13);
    expect(add?.submenu?.find((item) => item.label === '顺序')?.divider).toBeFalsy();
    expect(add?.submenu?.find((item) => item.label === '重试')?.divider).toBe(true);
    expect(add?.submenu?.find((item) => item.label === '识别条件')?.divider).toBe(true);
    expect(findItem(menu, 'delete')?.danger).toBe(true);
  });

  it('添加子节点：点具体类型触发 addChild；结构不允许时整项置灰并说明', () => {
    const addSpy = handlers();
    const menu = buildPolicyNodeMenu(
      { doc: docOf(node('root', 'selector')), nodeId: 'root', clipboardAvailable: false, collapsed: false },
      addSpy,
    );
    findItem(menu, 'add')?.submenu?.find((item) => item.label === '守卫')?.onSelect?.();
    expect(addSpy.addChild).toHaveBeenCalledWith('guard');

    const leafMenu = buildPolicyNodeMenu(
      { doc: docOf(node('root', 'selector', [node('leaf', 'skill')])), nodeId: 'leaf', clipboardAvailable: true, collapsed: false },
      handlers(),
    );
    const leafAdd = findItem(leafMenu, 'add');
    expect(leafAdd?.disabled).toBe(true);
    expect(leafAdd?.hint).toContain('不能再加子节点');
    expect(leafAdd?.submenu).toBeUndefined();
    // 叶子也不能粘贴
    expect(findItem(leafMenu, 'paste')?.disabled).toBe(true);
  });

  it('粘贴：没有剪贴板时置灰，有剪贴板且目标可加子节点时可用', () => {
    const empty = buildPolicyNodeMenu(
      { doc: docOf(node('root', 'sequence')), nodeId: 'root', clipboardAvailable: false, collapsed: false },
      handlers(),
    );
    expect(findItem(empty, 'paste')?.disabled).toBe(true);
    expect(findItem(empty, 'paste')?.hint).toBe('剪贴板为空');

    const spies = handlers();
    const ready = buildPolicyNodeMenu(
      { doc: docOf(node('root', 'sequence')), nodeId: 'root', clipboardAvailable: true, collapsed: false },
      spies,
    );
    const paste = findItem(ready, 'paste');
    expect(paste?.disabled).toBeFalsy();
    paste?.onSelect?.();
    expect(spies.paste).toHaveBeenCalledTimes(1);
  });

  it('折叠/展开：无子节点置灰；有子节点按当前状态显示动作', () => {
    const leaf = buildPolicyNodeMenu(
      { doc: docOf(node('root', 'skill')), nodeId: 'root', clipboardAvailable: false, collapsed: false },
      handlers(),
    );
    expect(findItem(leaf, 'collapse')?.disabled).toBe(true);
    expect(findItem(leaf, 'collapse')?.hint).toBe('没有子节点');

    const spies = handlers();
    const expanded = buildPolicyNodeMenu(
      { doc: docOf(node('root', 'sequence', [node('a', 'skill')])), nodeId: 'root', clipboardAvailable: false, collapsed: true },
      spies,
    );
    expect(findItem(expanded, 'collapse')?.label).toBe('展开子树');
    findItem(expanded, 'collapse')?.onSelect?.();
    expect(spies.toggleCollapse).toHaveBeenCalledTimes(1);
  });

  it('复制/删除回调、锁定与未知节点返回空菜单', () => {
    const spies = handlers();
    const menu = buildPolicyNodeMenu(
      { doc: docOf(node('root', 'sequence', [node('a', 'skill')])), nodeId: 'a', clipboardAvailable: false, collapsed: false },
      spies,
    );
    findItem(menu, 'copy')?.onSelect?.();
    findItem(menu, 'delete')?.onSelect?.();
    expect(spies.copy).toHaveBeenCalledTimes(1);
    expect(spies.remove).toHaveBeenCalledTimes(1);

    const doc = docOf(node('root', 'sequence', [node('a', 'skill')]));
    expect(
      buildPolicyNodeMenu({ doc, nodeId: 'a', clipboardAvailable: false, collapsed: false, locked: true }, spies),
    ).toEqual([]);
    expect(
      buildPolicyNodeMenu({ doc, nodeId: 'ghost', clipboardAvailable: false, collapsed: false }, spies),
    ).toEqual([]);
    expect(
      buildPolicyNodeMenu({ doc: docOf(null), nodeId: 'a', clipboardAvailable: false, collapsed: false }, spies),
    ).toEqual([]);
  });
});
