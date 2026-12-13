/**
 * 独立窗口里的 AI 识别编辑器（`?pane=ai&device=...&label=...`）。
 *
 * 和画面独立窗口一样：主窗口里继续干活，AI 识别器可以单独丢到另一块屏。
 * 独立 WebView 有自己的 store：挂载时把 `ui.store.aiEditor` 指到 URL 里的识别器，
 * 用户「返回工作流 / 保存关闭」把它置空后，这个窗口自己关掉。
 *
 * 注意：必须**先看到非空 aiEditor** 之后再等它变空才关窗；否则挂载后的第一轮
 * effect（aiEditor 还是初始 null）会把刚建出来的窗口立刻关掉（表现为"闪退"）。
 */
import { useEffect, useRef } from 'react';

import { YoloRecognizerPane } from '@/features/device/yolo/YoloRecognizerPane';
import { devLog } from '@/lib/rpc';
import { useUiStore } from '@/stores/ui.store';

export function AiStandalonePane({
  deviceId,
  label,
}: {
  readonly deviceId: string;
  readonly label: string | null;
}): React.ReactNode {
  const aiEditor = useUiStore((state) => state.aiEditor);
  /** 编辑器真正被打开过（aiEditor 非空）之后，才允许"置空 = 关窗" */
  const hasOpenedEditor = useRef(false);

  useEffect(() => {
    useUiStore.getState().openAiEditor(deviceId, label, '');
    devLog(`独立 AI 识别窗口已挂载: device=${deviceId} label=${label ?? '新建'}`);
  }, [deviceId, label]);

  useEffect(() => {
    if (aiEditor !== null) {
      hasOpenedEditor.current = true;
      return;
    }
    if (!hasOpenedEditor.current) {
      return;
    }
    void import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) => getCurrentWindow().close())
      .catch((error: unknown) => {
        devLog(`关闭 AI 识别窗口失败: ${error instanceof Error ? error.message : String(error)}`);
      });
  }, [aiEditor]);

  return <YoloRecognizerPane deviceId={deviceId} label={label} />;
}
