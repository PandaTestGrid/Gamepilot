import { ScanText } from 'lucide-react';
import type { ReactNode } from 'react';

import { YoloExampleGallery } from '@/components/yolo/YoloExampleGallery';
import { StatusDot } from '@/layout/shell/PanelShell';
import { cn } from '@/lib/utils';
import { MaterialItemActionsBar, MaterialName, type MaterialItemProps } from './MaterialItemControls';
import { MaterialTemplateThumb } from './MaterialTemplateThumb';

export function MaterialTile({ item, deviceId, galleryRevision, state, actions }: MaterialItemProps): ReactNode {
  const { enabled, pass, tone, stateLabel, usageText } = state;
  const editingError = actions.editing?.error;
  const thumb =
    (item.type === 'template' || item.type === 'ocr') && item.template ? (
      <MaterialTemplateThumb item={item} />
    ) : item.type === 'yolo' ? (
      <YoloExampleGallery
        deviceId={deviceId}
        label={item.label}
        examplesCount={item.examplesCount}
        revision={galleryRevision}
        presentation="tile"
        tileSize={36}
        classes={item.classes}
      />
    ) : (
      <span
        className="flex size-10 items-center justify-center rounded-sm border border-line bg-raised"
        title={item.type === 'ocr' ? `OCR 识别器：读「${item.text ?? ''}」` : '颜色识别器'}
      >
        {item.type === 'ocr' ? <ScanText className="size-4 text-brand" /> : null}
      </span>
    );
  return (
    <div
      data-testid={`material-tile-${item.label}`}
      className="group flex w-full min-w-0 flex-col gap-0.5 rounded-sm border border-line bg-panel p-1 hover:border-brand/50 hover:bg-raised/40"
    >
      <div className="relative flex h-10 items-center justify-center overflow-hidden rounded-sm bg-canvas">
        {thumb}
        <span className="absolute top-1 left-1">
          <StatusDot tone={tone} />
        </span>
        <span
          className={cn(
            'absolute top-1 right-1 rounded-sm bg-panel/80 px-0.5 text-[10px] tabular-nums',
            pass ? 'text-confirmed' : 'text-dim',
          )}
        >
          {enabled ? item.score.toFixed(2) : '—'}
        </span>
      </div>
      <MaterialName label={item.label} actions={actions} compact />
      <div className="flex items-center justify-between gap-0.5">
        <span className="min-w-0 truncate text-[10px] text-faint" title={usageText}>
          {stateLabel}
        </span>
        <span className="flex shrink-0 items-center">
          <MaterialItemActionsBar item={item} state={state} actions={actions} compact />
        </span>
      </div>
      {editingError ? (
        <span className="truncate text-[10px] text-failed" title={editingError}>
          {editingError}
        </span>
      ) : null}
    </div>
  );
}
