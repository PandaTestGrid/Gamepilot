/** Keep the accepted match visible without animating away from its pixels. */
import { useLayoutEffect, type RefObject } from 'react';

export function useMatchFrameFollow(viewport: RefObject<HTMLDivElement | null>, active: boolean,
  left: number, top: number, width: number, height: number) {
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!active || !element || !width || !height || !element.clientWidth || !element.clientHeight) return;
    const margin = 24;
    let x = element.scrollLeft;
    let y = element.scrollTop;
    if (left < x + margin) x = Math.max(0, left - margin);
    else if (left + width > x + element.clientWidth - margin) x = Math.max(0, left + width - element.clientWidth + margin);
    if (top < y + margin) y = Math.max(0, top - margin);
    else if (top + height > y + element.clientHeight - margin) y = Math.max(0, top + height - element.clientHeight + margin);
    element.scrollTo({ left: x, top: y, behavior: 'instant' });
  }, [active, height, left, top, viewport, width]);
}
