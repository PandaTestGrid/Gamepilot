import { useEffect } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isTauriEnv } from '@/lib/window/windows';
import { devLog } from '@/lib/rpc';

/** Native WebView destruction does not unmount React. Delay close until inference drains. */
export function useSegmentationWindowClose(stop: () => Promise<unknown>) {
  useEffect(() => {
    if (!isTauriEnv()) return;
    let disposed = false;
    let closing = false;
    let allowed = false;
    let unlisten: (() => void) | undefined;
    const current = getCurrentWindow();
    void current.onCloseRequested(event => {
      if (allowed) return;
      event.preventDefault();
      if (closing) return;
      closing = true;
      void stop().finally(() => {
        allowed = true;
        return current.close();
      }).catch(error => { closing = false; allowed = false; devLog(`关闭分割窗口失败: ${String(error)}`); });
    }).then(off => { if (disposed) off(); else unlisten = off; }).catch(error => devLog(`订阅分割窗口关闭失败: ${String(error)}`));
    return () => { disposed = true; unlisten?.(); };
  }, [stop]);
}
