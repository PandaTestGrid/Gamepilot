import { createContext, useContext } from 'react';

/**
 * 停靠面板的「展开 / 还原」（类似编辑器把面板最大化占满整个停靠区，其他面板让位但不卸载）。
 * 不是系统窗口全屏（F11 归 WindowMenu / useWindowFullscreen 管）。
 */
export interface DockExpandValue {
  /** 是否有可展开的停靠区：只有主窗口的 Dock 布局才有，独立窗口 / 浏览器预览没有 */
  readonly canExpand: boolean;
  /** 当前占满停靠区的面板 id；没有面板展开时为 null */
  readonly expandedPanelId: string | null;
  /** 展开或还原指定面板 */
  readonly toggleExpand: (panelId: string) => void;
}

export const NO_DOCK_EXPAND: DockExpandValue = {
  canExpand: false,
  expandedPanelId: null,
  toggleExpand: () => undefined,
};

export const DockExpandContext = createContext<DockExpandValue>(NO_DOCK_EXPAND);

export function useDockExpand(): DockExpandValue {
  return useContext(DockExpandContext);
}