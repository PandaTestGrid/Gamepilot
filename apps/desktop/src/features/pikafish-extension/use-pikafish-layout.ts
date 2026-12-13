/**
 * 中国象棋辅助的可拖布局：桌面宽度时「棋盘 | 分析侧栏」横排，
 * 窄容器（宿主右栏约 280px）时改成上下排。两套比例各自记忆，互不覆盖。
 */
import { useEffect, useState, type RefObject } from 'react';

import { PIKAFISH_LAYOUT, PIKAFISH_NARROW_LAYOUT } from '@/layout/shell/layout-specs';
import { useLayoutGroup } from '@/layout/shell/useLayoutGroup';

/** 小于这个宽度就上下排（与斗地主辅助一致）。 */
export const PIKAFISH_NARROW_WIDTH = 700;

export function usePikafishLayout(host: RefObject<HTMLElement | null>) {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const measure = (): void => setNarrow(element.clientWidth < PIKAFISH_NARROW_WIDTH);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [host]);
  const spec = narrow ? PIKAFISH_NARROW_LAYOUT : PIKAFISH_LAYOUT;
  return { narrow, spec, group: useLayoutGroup(spec) };
}
