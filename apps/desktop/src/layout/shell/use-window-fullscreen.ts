/**
 * 窗口全屏（Tauri 原生窗口全屏，不是浏览器里的元素全屏）。
 *
 * 状态从 Tauri 读；进出全屏（按钮 / F11 / 菜单 / 系统绿点）都会触发窗口 resize，
 * 借 onResized 同步，所以图标和菜单文案不会各说各话。
 * 没有 Tauri 环境（浏览器预览 / 单测）或调用失败时静默忽略。
 */
import { useCallback, useEffect, useState } from 'react';

import { devLog } from '@/lib/rpc';

export interface WindowFullscreen {
  readonly fullscreen: boolean;
  readonly toggle: () => void;
}

export function useWindowFullscreen(): WindowFullscreen {
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void import('@tauri-apps/api/window')
      .then(async ({ getCurrentWindow }) => {
        const win = getCurrentWindow();
        const sync = (): void => {
          void win
            .isFullscreen()
            .then((value) => {
              if (!disposed) setFullscreen(Boolean(value));
            })
            .catch(() => undefined);
        };
        sync();
        const off = await win.onResized(sync);
        if (disposed) off();
        else unlisten = off;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const toggle = useCallback((): void => {
    const next = !fullscreen;
    void import('@tauri-apps/api/window')
      .then(async ({ getCurrentWindow }) => {
        await getCurrentWindow().setFullscreen(next);
        setFullscreen(next);
      })
      .catch((error: unknown) => {
        devLog(`切换全屏失败: ${error instanceof Error ? error.message : String(error)}`);
      });
  }, [fullscreen]);

  return { fullscreen, toggle };
}
