import { Link2, ScanText, Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';

import { YoloExampleGallery } from '@/components/yolo/YoloExampleGallery';
import { StatusDot } from '@/layout/shell/PanelShell';
import { cn } from '@/lib/utils';
import { MaterialItemActionsBar, MaterialName, type MaterialItemProps } from './MaterialItemControls';
import { MaterialTemplateThumb } from './MaterialTemplateThumb';
import { nextMaterialTarget } from './material-item-state';

export function MaterialRow({ item, deviceId, galleryRevision, state, actions, selectedNodeId, focusNode }: MaterialItemProps & {
  readonly selectedNodeId: string | null;
  readonly focusNode: (id: string) => void;
}): ReactNode {
  const { enabled, pass, tone, stateLabel, usage, blocked, usageText, jumpTargets } = state;
  const editingError = actions.editing?.error;
  const jumpToNextTarget = (): void => {
    const target = nextMaterialTarget(jumpTargets, selectedNodeId);
    if (target) focusNode(target);
  };
  return (
    <div className="border-b border-line/60 px-2 py-1 hover:bg-raised">
      <div className="flex h-[30px] items-center gap-2">
        {(item.type === 'template' || item.type === 'ocr') && item.template ? (
          <MaterialTemplateThumb item={item} />
        ) : (
          <span
            className="flex size-[26px] shrink-0 items-center justify-center rounded-sm border border-line bg-raised"
            title={
              item.type === 'color'
                ? '颜色识别器（纯色区域自动降级）'
                : item.type === 'ocr'
                  ? `OCR 识别器：读「${item.text ?? ''}」`
                  : item.type === 'yolo'
                    ? `AI 识别器：${(item.classes ?? []).join(' / ')}`
                    : '识别器'
            }
          >
            {item.type === 'ocr' ? (
              <ScanText className="size-3.5 text-brand" />
            ) : item.type === 'yolo' ? (
              <Sparkles className="size-3.5 text-brand" />
            ) : null}
          </span>
        )}
        <StatusDot tone={tone} />
        <MaterialName label={item.label} actions={actions} />
        <span className={cn('shrink-0 text-body', pass ? 'text-confirmed' : 'text-dim')}>
          {enabled ? item.score.toFixed(2) : '—'}
        </span>
        <span className="shrink-0 text-badge text-faint">
          {stateLabel}
        </span>
        {editingError ? (
          <span
            className="min-w-0 flex-1 truncate text-right text-badge text-failed"
            title={editingError}
          >
            {editingError}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        <div className="group relative inline-flex shrink-0">
          <button
            type="button"
            data-testid="recognizer-usage-badge"
            disabled={jumpTargets.length === 0}
            title={jumpTargets.length > 0 ? `${usageText}（点击定位到对应模块）` : usageText}
            aria-label={usageText}
            onClick={jumpToNextTarget}
            className={cn(
              'inline-flex h-5 shrink-0 items-center gap-0.5 rounded-sm border px-1 text-[10px]',
              blocked
                ? 'cursor-pointer border-pending/40 bg-pending/10 text-pending hover:border-pending hover:bg-pending/20'
                : 'cursor-default border-line text-faint',
            )}
          >
            <Link2 className="size-2.5 shrink-0" strokeWidth={2} />
            <span>{usage.total > 0 ? usage.total : '0'}</span>
          </button>
          <div role="tooltip" className=" absolute right-0 bottom-full z-30 hidden pb-1 group-hover:block">
            <div className="w-max max-w-[260px] rounded-sm border border-line bg-panel px-2 py-1.5 text-left text-[11px] leading-snug whitespace-normal text-fg shadow-md">
              {jumpTargets.length > 0 ? (
                <div className="flex flex-col gap-0.5">
                  <div className="text-[10px] text-faint">正在被引用（点击跳转）：</div>
                  {jumpTargets.map((target) => (
                    <button
                      key={target.id}
                      type="button"
                      data-testid="recognizer-usage-target"
                      onClick={() => focusNode(target.id)}
                      className={cn(
                        'truncate rounded-sm px-1 py-0.5 text-left hover:bg-raised hover:text-brand',
                        selectedNodeId === target.id && 'bg-active text-brand',
                      )}
                    >
                      {target.label}
                    </button>
                  ))}
                  {usage.edges.map((edge) => (
                    <div key={edge.id} className="px-1 py-0.5 text-dim">
                      {edge.id}（{edge.reasons.join(' + ')}）
                    </div>
                  ))}
                </div>
              ) : (
                <span className="text-faint">{usageText}</span>
              )}
            </div>
          </div>
        </div>
        <MaterialItemActionsBar item={item} state={state} actions={actions} />
      </div>
      {item.type === 'yolo' ? (
        <YoloExampleGallery
          deviceId={deviceId}
          label={item.label}
          examplesCount={item.examplesCount}
          revision={galleryRevision}
        />
      ) : null}
    </div>
  );
}
