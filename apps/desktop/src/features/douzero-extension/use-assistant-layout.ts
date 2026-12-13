/**
 * 斗地主辅助的两层可拖布局：
 *   外层 = 画面树（左/上） | 侧栏「识别 · 设置 · 牌局」（右/下）
 *   内层 = 截图（上） | 模型输出（下，紧贴图片下方）
 *
 * 扩展会被塞进宿主右栏（约 280px）也会被弹成大窗，所以按容器宽度分两套记忆，
 * 窄的时候横排改成上下排，拖动比例各自记住，互不覆盖。
 */
import { useEffect, useState, type RefObject } from 'react';

import {
  DOUZERO_LAYOUT,
  DOUZERO_NARROW_LAYOUT,
  DOUZERO_NARROW_STAGE_LAYOUT,
  DOUZERO_STAGE_LAYOUT,
} from '@/layout/shell/layout-specs';
import { useLayoutGroup } from '@/layout/shell/useLayoutGroup';

/** 小于这个宽度就上下排（与设计稿的窄栏一致）。 */
export const DOUZERO_NARROW_WIDTH = 700;

export function useAssistantLayout(host: RefObject<HTMLElement | null>) {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const measure = (): void => setNarrow(element.clientWidth < DOUZERO_NARROW_WIDTH);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [host]);
  const outerSpec = narrow ? DOUZERO_NARROW_LAYOUT : DOUZERO_LAYOUT;
  const stageSpec = narrow ? DOUZERO_NARROW_STAGE_LAYOUT : DOUZERO_STAGE_LAYOUT;
  return {
    narrow,
    outerSpec,
    stageSpec,
    outer: useLayoutGroup(outerSpec),
    stage: useLayoutGroup(stageSpec),
  };
}
