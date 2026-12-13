/** Right-panel save action, directly below detection controls. */
import { type ReactNode } from 'react';

import type { YoloDialogModel } from '@/features/device/yolo/dialog/use-yolo-dialog';
import { cn } from '@/lib/utils';

export function YoloDialogFooter({ dialog }: { readonly dialog: YoloDialogModel }): ReactNode {
  const { frameNote, saveHint, canSave, saving, isEditMode, submit } = dialog;
  return (
    <div className="mt-2 flex flex-col gap-1" data-testid="yolo-save-actions">
      <button
        type="button"
        data-testid="yolo-save"
        disabled={!canSave}
        title={saveHint ?? undefined}
        onClick={() => void submit()}
        className={cn(
          'h-6 w-full rounded-sm bg-brand px-3 text-badge font-medium text-[#0b0d12] enabled:hover:opacity-90',
          !canSave && 'cursor-not-allowed opacity-40',
        )}
      >
        {saving
          ? '保存中…'
          : dialog.editorMode === 'dataset'
            ? '保存数据集'
            : isEditMode
              ? '保存修改'
              : '保存识别器'}
      </button>
      {frameNote ? (
        <p role="status" className="break-words text-badge text-pending">
          {frameNote}
        </p>
      ) : null}
    </div>
  );
}
