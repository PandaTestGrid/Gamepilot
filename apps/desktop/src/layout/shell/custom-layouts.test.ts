/**
 * 自定义布局的存取（UE 的加载/保存/移除布局）：
 * 比例 + 面板显隐一起存；坏数据逐条跳过；写失败不抛。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CUSTOM_LAYOUTS_KEY,
  defaultLayoutName,
  loadSavedLayouts,
  removeSavedLayout,
  saveSavedLayout,
  type LayoutView,
} from '@/layout/shell/custom-layouts';

const VIEW: LayoutView = {
  leftPaneOpen: false,
  editorPaneOpen: false,
  rightPaneOpen: true,
  materialOpen: true,
  flowDockOpen: true,
  flowDockTab: 'console',
  dockOpen: true,
  dockTab: 'logs',
};

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('自定义布局', () => {
  it('保存 → 读回：比例与面板显隐都在', () => {
    expect(
      saveSavedLayout('我的布局', {
        sizes: { 'gamepilot.layout.v1': { screen: 30, graph: 50, right: 20 } },
        view: VIEW,
      }),
    ).toBe(true);

    const layouts = loadSavedLayouts();
    expect(layouts['我的布局']?.sizes['gamepilot.layout.v1']).toEqual({
      screen: 30,
      graph: 50,
      right: 20,
    });
    expect(layouts['我的布局']?.view).toEqual(VIEW);
    expect(layouts['我的布局']?.savedAt).toBeGreaterThan(0);
  });

  it('同名保存 = 覆盖，不产生第二份', () => {
    saveSavedLayout('A', { sizes: {}, view: VIEW });
    saveSavedLayout('A', { sizes: { g: { p: 60 } }, view: { ...VIEW, leftPaneOpen: true } });

    expect(Object.keys(loadSavedLayouts())).toEqual(['A']);
    expect(loadSavedLayouts().A?.sizes.g).toEqual({ p: 60 });
  });

  it('移除后列表里没有；移除不存在的返回 false', () => {
    saveSavedLayout('A', { sizes: {}, view: VIEW });
    expect(removeSavedLayout('A')).toBe(true);
    expect(loadSavedLayouts()).toEqual({});
    expect(removeSavedLayout('A')).toBe(false);
  });

  it('坏数据（不是 JSON / 结构不对）当没有，不崩', () => {
    localStorage.setItem(CUSTOM_LAYOUTS_KEY, '{not json');
    expect(loadSavedLayouts()).toEqual({});

    localStorage.setItem(CUSTOM_LAYOUTS_KEY, JSON.stringify({ A: 'x', B: { sizes: 'nope' } }));
    const layouts = loadSavedLayouts();
    expect(Object.keys(layouts)).toEqual(['B']);
    expect(layouts.B?.sizes).toEqual({});
    expect(layouts.B?.view.leftPaneOpen).toBe(true); // 缺字段按默认
    expect(layouts.B?.view.editorPaneOpen).toBe(true);
  });

  it('localStorage 写失败（隐私模式/配额满）当没保存，不抛', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(saveSavedLayout('A', { sizes: {}, view: VIEW })).toBe(false);
  });

  it('默认名字避重：布局 1 → 布局 2', () => {
    expect(defaultLayoutName([])).toBe('布局 1');
    expect(defaultLayoutName(['布局 1'])).toBe('布局 2');
    expect(defaultLayoutName(['自定义', '布局 2'])).toBe('布局 3');
  });
});
