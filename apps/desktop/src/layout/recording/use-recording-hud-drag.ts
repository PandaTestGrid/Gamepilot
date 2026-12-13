/** 录制小窗始终使用画面容器的局部坐标；布局变化后重新收回边界。 */
import { type PointerEvent as ReactPointerEvent, useLayoutEffect, useRef, useState } from 'react';

interface Position {
  x: number;
  y: number;
}

export function useRecordingHudDrag(visible: boolean, collapsed: boolean) {
  const root = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<Position | null>(null);
  const drag = useRef<{ startX: number; startY: number; origin: Position } | null>(null);

  const clamp = (point: Position): Position => {
    const element = root.current;
    const host = element?.parentElement;
    if (!element || !host) return point;
    return {
      x: Math.min(Math.max(0, point.x), Math.max(0, host.clientWidth - element.offsetWidth)),
      y: Math.min(Math.max(0, point.y), Math.max(0, host.clientHeight - element.offsetHeight)),
    };
  };

  useLayoutEffect(() => {
    const element = root.current;
    const host = element?.parentElement;
    if (!visible || !element || !host) return;
    const constrain = (): void => {
      setPosition((current) => {
        if (!current) return current;
        const next = {
          x: Math.min(Math.max(0, current.x), Math.max(0, host.clientWidth - element.offsetWidth)),
          y: Math.min(Math.max(0, current.y), Math.max(0, host.clientHeight - element.offsetHeight)),
        };
        return next.x === current.x && next.y === current.y ? current : next;
      });
    };
    // 收起后拖到右下角再展开：在绘制前收回，不能等 observer 下一帧才修正。
    constrain();
    const observer = new ResizeObserver(constrain);
    observer.observe(host);
    observer.observe(element);
    return () => observer.disconnect();
  }, [visible, collapsed]);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.stopPropagation();
    if (event.button !== 0) return;
    const element = root.current;
    const host = element?.parentElement;
    if (!element || !host) return;
    const rect = element.getBoundingClientRect();
    const bounds = host.getBoundingClientRect();
    const origin = clamp({
      x: rect.left - bounds.left - host.clientLeft + host.scrollLeft,
      y: rect.top - bounds.top - host.clientTop + host.scrollTop,
    });
    drag.current = { startX: event.clientX, startY: event.clientY, origin };
    setPosition(origin);
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const current = drag.current;
    if (!current) return;
    event.stopPropagation();
    setPosition(
      clamp({
        x: current.origin.x + event.clientX - current.startX,
        y: current.origin.y + event.clientY - current.startY,
      }),
    );
  };
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.stopPropagation();
    drag.current = null;
  };

  return {
    root,
    position,
    dragHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
      onLostPointerCapture: endDrag,
    },
  };
}
