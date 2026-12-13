/**
 * 把 Finder 里的文件拖到指定面板：Tauri 原生拖拽给的是真实路径。
 *
 * 不用 HTML5 `ondrop` + `dataTransfer.files`：Tauri webview 里文件拖拽由原生层接管，
 * HTML5 那条路拿不到路径。不在 Tauri 里（浏览器 / vitest）时静默不生效。
 */
import { useEffect, useRef, type RefObject } from 'react';

import { devLog } from '@/lib/rpc';

export interface NativeFileDropHandlers {
  /** 有东西拖到目标面板内（用来点亮落点提示） */
  readonly onEnter: () => void;
  /** 拖走了 / 松手了 */
  readonly onLeave: () => void;
  /** 松手：给出这次拖进来的所有路径 */
  readonly onDrop: (paths: readonly string[]) => void;
}

type DragPayload = { type: string; paths?: readonly string[]; position?: { x: number; y: number } };
type WebviewModule = {
  getCurrentWebview: () => {
    onDragDropEvent: (handler: (event: { payload: DragPayload }) => void) => Promise<() => void>;
  };
};

export function useNativeFileDrop(target: RefObject<HTMLElement | null>, handlers: NativeFileDropHandlers): void {
  // 回调放 ref：重新订阅会漏掉拖动过程中的事件，所以只在挂载/卸载时订阅一次
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });

  useEffect(() => {
    let stop: (() => void) | undefined;
    let alive = true;
    void (async () => {
      try {
        const module = (await import('@tauri-apps/api/webview')) as unknown as WebviewModule;
        const unlisten = await module.getCurrentWebview().onDragDropEvent((event) => {
          const { type, position } = event.payload;
          devLog(`原生拖拽事件 ${type} paths=${(event.payload.paths ?? []).join('|')} pos=${position ? `${position.x},${position.y}` : '-'}`);
          if (type === 'leave') {
            latest.current.onLeave();
            return;
          }
          if (type !== 'enter' && type !== 'over' && type !== 'drop') return;
          // Tauri 给的是窗口级物理像素；只有落在目标面板里才算数。
          const scale = window.devicePixelRatio || 1;
          const node =
            position && Number.isFinite(position.x) && Number.isFinite(position.y)
              ? document.elementFromPoint(position.x / scale, position.y / scale)
              : null;
          if (!node || !target.current?.contains(node)) {
            latest.current.onLeave();
            return;
          }
          if (type === 'drop') {
            latest.current.onDrop(event.payload.paths ?? []);
          } else {
            latest.current.onEnter();
          }
        });
        if (alive) stop = unlisten;
        else unlisten();
      } catch (error) {
        // 不在 Tauri 里（浏览器 / 测试）：没有拖拽事件可用，正常降级
        devLog(`原生拖拽订阅失败: ${error instanceof Error ? error.message : String(error)}`);
      }
    })();
    return () => {
      alive = false;
      stop?.();
    };
  }, [target]);
}
