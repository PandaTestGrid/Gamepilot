import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_SIDEBAR_ORDER,
  normalizeSidebarOrder,
  reorderSidebarViews,
  SIDEBAR_ORDER_STORAGE_KEY,
  useSidebarViewStore,
} from './sidebar-view.store';

beforeEach(() => {
  window.localStorage.clear();
  useSidebarViewStore.setState({ view: 'workspace', order: [...DEFAULT_SIDEBAR_ORDER] });
});

describe('右栏页签顺序', () => {
  it('默认顺序把素材排在第二个', () => {
    expect(DEFAULT_SIDEBAR_ORDER).toEqual(['workspace', 'materials', 'extensions', 'training', 'target-follow', 'map']);
  });

  it('归一化只保留已知页签、去重并补齐缺失项', () => {
    expect(normalizeSidebarOrder(null)).toEqual([...DEFAULT_SIDEBAR_ORDER]);
    expect(normalizeSidebarOrder(['map', 'map', 'unknown', 42, 'materials'])).toEqual([
      'map',
      'materials',
      'workspace',
      'extensions',
      'training',
      'target-follow',
    ]);
  });

  it('拖动到目标前后得到新顺序；原地或非法拖动不变', () => {
    const order = [...DEFAULT_SIDEBAR_ORDER];
    expect(reorderSidebarViews(order, 'materials', 'map', true)).toEqual([
      'workspace',
      'extensions',
      'training',
      'target-follow',
      'map',
      'materials',
    ]);
    expect(reorderSidebarViews(order, 'map', 'workspace', false)).toEqual([
      'map',
      'workspace',
      'materials',
      'extensions',
      'training',
      'target-follow',
    ]);
    expect(reorderSidebarViews(order, 'materials', 'materials', false)).toEqual(order);
    expect(reorderSidebarViews(order, 'materials', 'extensions', false)).toEqual(order);
  });

  it('moveView 更新顺序并写入本地存储', () => {
    useSidebarViewStore.getState().moveView('materials', 'map', true);
    const moved = ['workspace', 'extensions', 'training', 'target-follow', 'map', 'materials'] as const;
    expect(useSidebarViewStore.getState().order).toEqual([...moved]);
    expect(JSON.parse(window.localStorage.getItem(SIDEBAR_ORDER_STORAGE_KEY) ?? 'null')).toEqual([...moved]);
    expect(normalizeSidebarOrder(JSON.parse(window.localStorage.getItem(SIDEBAR_ORDER_STORAGE_KEY) ?? 'null'))).toEqual([
      ...moved,
    ]);
    // 不改变当前选中的视图
    expect(useSidebarViewStore.getState().view).toBe('workspace');
  });

  it('重复拖到同一位置不产生多余写入', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem');
    useSidebarViewStore.getState().moveView('materials', 'extensions', false);
    useSidebarViewStore.getState().moveView('materials', 'materials', false);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
