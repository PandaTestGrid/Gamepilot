/**
 * 画面容器尺寸诊断：只在前几秒打几次日志，
 * 用来确认「容器真的被压成 0 高度」这类布局问题。
 *
 * 抽出来的原因：`ScreenPane` 的 `SingleScreen` 里这段 effect 逐字写了两遍，
 * 而且两边依赖一个 `[viewport]`、一个 `[]`（第二份永远只跑第一次挂载）——
 * 统一成 `[viewport]`：ref 对象在组件生命周期内稳定，等价于原来那份正确的行为。
 */
import { type RefObject, useEffect } from 'react';

import { devLog } from '@/lib/rpc';

export function useScreenSizeDiagnostics(viewport: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const node = viewport.current;
    if (!node) {
      return;
    }
    let ticks = 0;
    const report = (): void => {
      ticks += 1;
      if (ticks <= 3) {
        devLog(`画面容器 ${node.clientWidth}x${node.clientHeight}`);
      }
    };
    report();
    const timer = setInterval(report, 1500);
    const observer = new ResizeObserver(report);
    observer.observe(node);
    return () => {
      clearInterval(timer);
      observer.disconnect();
    };
  }, [viewport]);
}
