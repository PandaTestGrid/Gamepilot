import { useRef, useState, type PointerEvent } from 'react';

export function useVisionPanelWidth() {
  const [width, setWidth] = useState(288);
  const drag = useRef<{ x: number; width: number; max: number } | null>(null);
  const clamp = (value: number, max = 560): number => Math.max(Math.min(220, max), Math.min(max, value));
  return {
    width,
    onPointerDown: (event: PointerEvent<HTMLElement>): void => {
      if (event.button !== 0) return;
      const panel = event.currentTarget.parentElement!;
      const parentWidth = panel.parentElement?.getBoundingClientRect().width ?? 1000;
      drag.current = {
        x: event.clientX,
        width: panel.getBoundingClientRect().width,
        max: Math.min(560, parentWidth * 0.6),
      };
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: (event: PointerEvent<HTMLElement>): void => {
      const start = drag.current;
      if (start) setWidth(clamp(start.width + event.clientX - start.x, start.max));
    },
    onPointerUp: (event: PointerEvent<HTMLElement>): void => {
      drag.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId))
        event.currentTarget.releasePointerCapture(event.pointerId);
    },
    cancel: (): void => {
      drag.current = null;
    },
    adjust: (delta: number): void => setWidth((current) => clamp(current + delta)),
  };
}
