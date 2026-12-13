/**
 * AI 识别器弹窗（全屏 modal 外壳）。内容体与中间编辑器面板共用 `YoloRecognizerEditor`。
 *
 * 保留给独立窗口/旧交互；主界面入口已改为中间的 `YoloRecognizerPane`。
 */
import { Sparkles, X } from 'lucide-react';
import { type ReactNode } from 'react';

import { YoloRecognizerEditor } from '@/features/device/yolo/YoloRecognizerEditor';
import { YoloRecognizerNameField } from '@/features/device/yolo/YoloRecognizerNameField';
import type { YoloDialogModel } from '@/features/device/yolo/dialog/use-yolo-dialog';
import { cn } from '@/lib/utils';
import { isPaneWindow } from '@/lib/window/windows';

function DialogHeader({
  dialog,
  tabs,
  onClose,
}: {
  readonly dialog: YoloDialogModel;
  readonly editLabel: string | null;
  readonly tabs: ReactNode;
  readonly onClose: () => void;
}): ReactNode {
  const { ready, checkingComponent, deviceChip, headerStatus } = dialog;
  return (
    <header className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-2">
      <Sparkles className="size-3.5 shrink-0 text-brand" strokeWidth={1.75} />
      <span className="shrink-0 text-panelhead font-medium text-fg">AI 识别</span>
      {dialog.editorMode === 'dataset' ? <YoloRecognizerNameField dialog={dialog} /> : null}
      {tabs}
      <div className="ml-auto flex shrink-0 items-center gap-2">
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
        <button
          type="button"
          aria-label="关闭"
          onClick={onClose}
          className="flex size-6 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
        >
          <X className="size-3.5" />
        </button>
      </div>
    </header>
  );
}

export function YoloRecognizerDialog({
  deviceId,
  open,
  editLabel = null,
  onClose,
  standalone = false,
}: {
  deviceId: string;
  open: boolean;
  /** 传了就进入编辑模式（素材区点铅笔打开） */
  editLabel?: string | null;
  onClose: () => void;
  /** 只在独立窗口中显示设备控制工具。 */
  standalone?: boolean;
}): ReactNode {
  if (!open) {
    return null;
  }
  const inStandalonePane = standalone || isPaneWindow();
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
      onMouseDown={onClose}
    >
      <div
        data-testid="yolo-recognizer-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={editLabel ? `编辑 AI 识别器 ${editLabel}` : 'AI 识别器'}
        className="flex h-[min(92vh,900px)] w-[min(1240px,96vw)] flex-col overflow-hidden rounded-md border border-line bg-panel text-body"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <YoloRecognizerEditor
          deviceId={deviceId}
          editLabel={editLabel}
          onClose={onClose}
          standalone={inStandalonePane}
          header={(dialog, tabs) => (
            <DialogHeader dialog={dialog} tabs={tabs} editLabel={editLabel} onClose={onClose} />
          )}
        />
      </div>
    </div>
  );
}
