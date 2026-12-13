/**
 * AI 识别器面板（中间编辑器区，VSCode 风格）：无 modal、h-full。
 *
 * 与 `YoloRecognizerDialog` 共用 `YoloRecognizerEditor`；关闭/保存成功都回到工作流画布。
 */
import { ArrowLeft, Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';

import { YoloRecognizerEditor } from '@/features/device/YoloRecognizerEditor';
import type { YoloDialogModel } from '@/features/device/yolo-dialog/use-yolo-dialog';
import { cn } from '@/lib/utils';
import { useUiStore } from '@/stores/ui.store';

function PaneHeader({
  dialog,
  label,
  onBack,
}: {
  readonly dialog: YoloDialogModel;
  readonly label: string | null;
  readonly onBack: () => void;
}): ReactNode {
  const { ready, checkingComponent, deviceChip, headerStatus, modelInfo } = dialog;
  return (
    <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
      <Sparkles className="size-3.5 shrink-0 text-brand" strokeWidth={1.75} />
      <span className="shrink-0 font-medium text-fg">AI 识别 · {label ?? '新建'}</span>
      <span className="min-w-0 truncate text-badge text-faint" title={modelInfo?.model ?? ''}>
        {modelInfo?.model ?? ''}
      </span>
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
        ) : null}
        <button
          type="button"
          data-testid="ai-pane-back"
          onClick={onBack}
          className="flex h-6 items-center gap-1 rounded-sm border border-line px-2 text-badge text-dim hover:bg-raised hover:text-fg"
        >
          <ArrowLeft className="size-3" strokeWidth={1.75} />
          返回工作流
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
  return (
    <div
      data-testid="yolo-recognizer-pane"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-panel text-body"
    >
      <YoloRecognizerEditor
        deviceId={deviceId}
        editLabel={label}
        onClose={closeAiEditor}
        header={(dialog) => <PaneHeader dialog={dialog} label={label} onBack={closeAiEditor} />}
      />
    </div>
  );
}
