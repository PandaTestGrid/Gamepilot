/**
 * AI 识别器面板（中间编辑器区，VSCode 风格）：无 modal、h-full。
 *
 * 与 `YoloRecognizerDialog` 共用 `YoloRecognizerEditor`；关闭/保存成功都回到工作流画布。
 */
import { Minus, Sparkles, Square, X } from 'lucide-react';
import type { ReactNode } from 'react';

import { YoloRecognizerEditor } from '@/features/device/yolo/YoloRecognizerEditor';
import type { YoloDialogModel } from '@/features/device/yolo/dialog/use-yolo-dialog';
import { cn } from '@/lib/utils';
import { isPaneWindow } from '@/lib/window/windows';
import { useDeviceStore } from '@/stores/device.store';
import { useUiStore } from '@/stores/ui.store';

function WindowControl({
  action,
  label,
  children,
}: {
  readonly action: 'minimize' | 'maximize' | 'close';
  readonly label: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => {
        void import('@tauri-apps/api/window')
          .then(({ getCurrentWindow }) => {
            const current = getCurrentWindow();
            if (action === 'minimize') return current.minimize();
            if (action === 'maximize') return current.toggleMaximize();
            return current.close();
          })
          .catch(() => undefined);
      }}
      className="flex w-9 items-center justify-center text-dim hover:bg-raised hover:text-fg"
    >
      {children}
    </button>
  );
}

function PaneHeader({
  dialog,
  label,
  deviceId,
  standalone,
  tabs,
  onBack,
}: {
  readonly dialog: YoloDialogModel;
  readonly label: string | null;
  readonly deviceId: string;
  readonly standalone: boolean;
  readonly tabs: ReactNode;
  readonly onBack: () => void;
}): ReactNode {
  const { ready, checkingComponent, deviceChip, headerStatus } = dialog;
  const deviceName = useDeviceStore(
    (state) => state.devices.find((device) => device.id === deviceId)?.name ?? '',
  );
  return (
    <header
      data-tauri-drag-region
      className="flex h-8 shrink-0 items-center gap-2 border-b border-line bg-panel px-2"
    >
      <Sparkles data-tauri-drag-region className="size-3.5 shrink-0 text-brand" strokeWidth={1.75} />
      <span data-tauri-drag-region className="shrink-0 text-badge text-dim">{label ?? '新建 AI 识别'}</span>
      {deviceName ? (
        <span data-tauri-drag-region className="shrink-0 truncate text-badge text-faint" title={deviceName}>
          {deviceName}
        </span>
      ) : null}
      <div className="mx-1 shrink-0">{tabs}</div>
      <div data-tauri-drag-region className="min-w-2 flex-1" />
      <div className="flex shrink-0 items-center gap-2">
        {ready ? (
          <span
            className="inline-flex items-center gap-1 rounded-sm border border-line px-1.5 py-0.5 text-[10px] text-dim"
            title={deviceChip?.title}
          >
            <span className={cn('size-1.5 rounded-full', deviceChip?.dot ?? 'bg-idle')} />
            {headerStatus}
          </span>
        ) : checkingComponent ? (
          <span className="inline-flex items-center gap-1 rounded-sm border border-line px-1.5 py-0.5 text-[10px] text-faint">
            <span className="size-1.5 animate-pulse rounded-full bg-idle" />
            检查组件…
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 rounded-sm border border-pending/40 px-1.5 py-0.5 text-[10px] text-pending">
            <span className="size-1.5 rounded-full bg-pending" />
            未安装 AI 组件
          </span>
        )}
        {standalone ? (
          <>
            <WindowControl action="minimize" label="最小化">
              <Minus className="size-3.5" strokeWidth={1.75} />
            </WindowControl>
            <WindowControl action="maximize" label="最大化">
              <Square className="size-3" strokeWidth={1.75} />
            </WindowControl>
          </>
        ) : null}
        <button
          type="button"
          data-testid="ai-pane-back"
          aria-label={standalone ? '关闭窗口' : '关闭识别器'}
          title={standalone ? '关闭窗口' : '关闭识别器并返回工作流'}
          onClick={onBack}
          className="flex size-6 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
        >
          <X className="size-3.5" strokeWidth={1.75} />
        </button>
      </div>
    </header>
  );
}

export function YoloRecognizerPane({
  deviceId,
  label,
}: {
  readonly deviceId: string;
  readonly label: string | null;
}): ReactNode {
  const closeAiEditor = useUiStore((state) => state.closeAiEditor);
  const standalone = isPaneWindow();
  /** 独立窗口里直接关窗（不走“返回工作流”）；主窗口里关掉文档回工作流。 */
  const close = (): void => {
    if (!standalone) {
      closeAiEditor();
      return;
    }
    void import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) => getCurrentWindow().close())
      .catch(() => closeAiEditor());
  };
  return (
    <div
      data-testid="yolo-recognizer-pane"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-panel text-body"
    >
      <YoloRecognizerEditor
        deviceId={deviceId}
        editLabel={label}
        onClose={close}
        standalone={standalone}
        header={(dialog, tabs) => (
          <PaneHeader
            dialog={dialog}
            tabs={tabs}
            label={label}
            deviceId={deviceId}
            standalone={standalone}
            onBack={close}
          />
        )}
      />
    </div>
  );
}
