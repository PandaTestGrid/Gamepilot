/**
 * Jev 左栏积木 → 画布：指针拖放（Tauri/WebView2 下 HTML5 DnD 常被原生层禁掉）。
 *
 * 和流程模块栏同一套思路：pointerdown 起手，移动超过阈值才算拖拽；
 * 松手时把「预设 + 屏幕坐标」交给画布注册的落点处理器（画布自己换算成画布坐标）。
 * 单击仍然是「加到末尾」，拖拽结束后紧跟的那次 click 会被吞掉。
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

import type { JevBlockPreset } from '@/lib/jev/jev-compile';

const DRAG_THRESHOLD_PX = 4;

type DropHandler = (preset: JevBlockPreset, clientX: number, clientY: number) => void;

export interface JevBlockDragContextValue {
  readonly isDraggingBlock: boolean;
  /** 鼠标按下时调用；移动超过阈值才真正开始拖。 */
  beginBlockPointerDrag: (preset: JevBlockPreset, label: string, event: React.PointerEvent) => void;
  /** 画布注册落点处理器（返回注销函数）；不在画布上松手不会调用。 */
  registerBlockDropHandler: (handler: DropHandler | null) => void;
  /** 拖拽刚结束后的那次 click 要吞掉，否则会再追加一个积木。 */
  consumeDragClick: () => boolean;
}

const JevBlockDragContext = createContext<JevBlockDragContextValue | null>(null);

const DISABLED_JEV_BLOCK_DRAG: JevBlockDragContextValue = {
  isDraggingBlock: false,
  beginBlockPointerDrag: () => undefined,
  registerBlockDropHandler: () => undefined,
  consumeDragClick: () => false,
};

/** 画布/单测里没挂 Provider 时退化成不可拖（单击照常可用）。 */
export function useJevBlockDrag(): JevBlockDragContextValue {
  return useContext(JevBlockDragContext) ?? DISABLED_JEV_BLOCK_DRAG;
}

export function JevBlockDragProvider({ children }: { readonly children: ReactNode }): ReactNode {
  const dropHandlerRef = useRef<DropHandler | null>(null);
  const pendingRef = useRef<{
    preset: JevBlockPreset;
    label: string;
    startX: number;
    startY: number;
    pointerId: number;
  } | null>(null);
  const captureElRef = useRef<HTMLElement | null>(null);
  const draggingRef = useRef(false);
  const suppressClickRef = useRef(false);
  const [ghost, setGhost] = useState<{ label: string; x: number; y: number } | null>(null);
  const [isDraggingBlock, setIsDraggingBlock] = useState(false);

  const registerBlockDropHandler = useCallback((handler: DropHandler | null) => {
    dropHandlerRef.current = handler;
  }, []);

  const beginBlockPointerDrag = useCallback(
    (preset: JevBlockPreset, label: string, event: React.PointerEvent) => {
      if (event.button !== 0) {
        return;
      }
      event.preventDefault();
      const target = event.currentTarget as HTMLElement;
      captureElRef.current = target;
      try {
        target.setPointerCapture(event.pointerId);
      } catch {
        /* 部分环境不支持 */
      }
      pendingRef.current = {
        preset,
        label,
        startX: event.clientX,
        startY: event.clientY,
        pointerId: event.pointerId,
      };
      draggingRef.current = false;
      suppressClickRef.current = false;
    },
    [],
  );

  useEffect(() => {
    const reset = (): void => {
      pendingRef.current = null;
      draggingRef.current = false;
      document.body.classList.remove('jev-block-pointer-dragging');
      setGhost(null);
      setIsDraggingBlock(false);
    };

    const onMove = (event: PointerEvent): void => {
      const pending = pendingRef.current;
      if (pending && event.pointerId !== pending.pointerId) {
        return;
      }
      // pointerup 丢了（切窗口 / 原生层吞掉）时用 buttons===0 兜底收尾，避免 ghost 一直挂着。
      if ((pending || draggingRef.current) && event.buttons === 0) {
        reset();
        return;
      }
      if (pending && !draggingRef.current) {
        const dx = event.clientX - pending.startX;
        const dy = event.clientY - pending.startY;
        if (Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX) {
          draggingRef.current = true;
          suppressClickRef.current = true;
          document.body.classList.add('jev-block-pointer-dragging');
          setIsDraggingBlock(true);
          setGhost({ label: pending.label, x: event.clientX, y: event.clientY });
        }
      }
      if (draggingRef.current) {
        setGhost((current) => (current ? { ...current, x: event.clientX, y: event.clientY } : current));
      }
    };

    const finish = (event: PointerEvent): void => {
      const pending = pendingRef.current;
      if (pending && event.pointerId !== pending.pointerId) {
        return;
      }
      const wasDragging = draggingRef.current;
      const preset = pending?.preset;
      const captureEl = captureElRef.current;
      pendingRef.current = null;
      draggingRef.current = false;
      captureElRef.current = null;
      document.body.classList.remove('jev-block-pointer-dragging');
      setGhost(null);
      setIsDraggingBlock(false);
      if (captureEl) {
        try {
          captureEl.releasePointerCapture(event.pointerId);
        } catch {
          /* ignore */
        }
      }
      if (wasDragging && preset) {
        dropHandlerRef.current?.(preset, event.clientX, event.clientY);
      }
    };

    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', finish, true);
    return () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', finish, true);
      document.body.classList.remove('jev-block-pointer-dragging');
    };
  }, []);

  const consumeDragClick = useCallback((): boolean => {
    const suppressed = suppressClickRef.current;
    suppressClickRef.current = false;
    return suppressed;
  }, []);

  const value: JevBlockDragContextValue = {
    isDraggingBlock,
    beginBlockPointerDrag,
    registerBlockDropHandler,
    consumeDragClick,
  };

  return (
    <JevBlockDragContext.Provider value={value}>
      {children}
      {ghost
        ? createPortal(
            <div
              data-testid="jev-block-drag-ghost"
              className="pointer-events-none fixed z-[9999] -translate-x-1/2 -translate-y-1/2 rounded-sm border border-line bg-panel px-2 py-1 text-badge text-fg shadow-none"
              style={{ left: ghost.x, top: ghost.y }}
            >
              {ghost.label}
            </div>,
            document.body,
          )
        : null}
    </JevBlockDragContext.Provider>
  );
}
