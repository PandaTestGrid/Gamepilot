import { useMemo, useState, type ReactNode } from 'react';
import { Check, ImageIcon, List, Trash2, X } from 'lucide-react';
import type { RecordingTake } from '@/features/device/yolo/YoloMediaPanels';
import type { YoloDialogModel } from './use-yolo-dialog';
import type { ExampleMark, Snapshot } from './types';
import { matchesAnnotationFrame } from './frame-identity';
import { cn } from '@/lib/utils';

/** 一张图（或一帧录像）的分组键：同一张图的框一起删。 */
function groupKeyOf(mark: ExampleMark): string {
  return mark.recordingId !== undefined && mark.frameIndex !== undefined
    ? JSON.stringify(['recording', mark.recordingId, mark.frameIndex])
    : JSON.stringify(['image', mark.imageSourceId ?? mark.image]);
}

/**
 * 资源库的纯 props 版本：数据标注编辑器直接用它，不再依赖整个 AI 对话框对象。
 * 同一套资源可切换名称列表或图片预览。
 */
export function DatasetResourcesView({
  marks,
  snapshot,
  selectedMarkId,
  selectAnnotation,
  setMarks,
  takes,
  activeTakeId,
  selectTake,
  busy = false,
}: {
  readonly marks: readonly ExampleMark[];
  readonly snapshot: Snapshot | null;
  readonly selectedMarkId?: string | null;
  readonly selectAnnotation: (id: string) => void;
  readonly setMarks: (marks: ExampleMark[]) => void;
  readonly takes: readonly RecordingTake[];
  readonly activeTakeId?: string | null;
  readonly selectTake: (id: string) => void;
  readonly busy?: boolean;
}): ReactNode {
  const images = useMemo(() => {
    const groups = new Map<string, ExampleMark[]>();
    for (const mark of marks) {
      if (mark.sample !== false || !mark.image) continue;
      const key = groupKeyOf(mark);
      const group = groups.get(key);
      if (group) group.push(mark);
      else groups.set(key, [mark]);
    }
    return [...groups.entries()];
  }, [marks]);
  const [preview, setPreview] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);

  const removeImage = (key: string): void => {
    const remaining = marks.filter((mark) => groupKeyOf(mark) !== key);
    setMarks([...remaining]);
    const next = remaining.find((mark) => mark.sample === false);
    if (next) selectAnnotation(next.id);
    setConfirming(null);
  };

  return (
    <aside aria-label="资源库" className="flex min-h-0 min-w-0 flex-col overflow-hidden bg-panel">
      <div className="flex h-7 shrink-0 items-center justify-end border-b border-line px-1">
        <button type="button" aria-label="图片预览" title={preview ? '切换为名称列表' : '切换为图片预览'}
          aria-pressed={preview} onClick={() => setPreview((value) => !value)}
          className={cn('grid size-6 shrink-0 place-items-center rounded-sm text-dim hover:bg-raised hover:text-fg', preview && 'bg-active text-fg')}>
          {preview ? <List className="size-3.5" strokeWidth={1.75} /> : <ImageIcon className="size-3.5" strokeWidth={1.75} />}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {images.map(([key, group], index) => {
          const mark = group[0]!;
          const active = matchesAnnotationFrame(mark, snapshot);
          const selected = selectedMarkId !== undefined && selectedMarkId !== null
            && group.some((item) => item.id === selectedMarkId);
          const confirmingThis = confirming === key;
          const name = mark.frameIndex !== undefined ? `帧 ${mark.frameIndex + 1}` : `图片 ${index + 1}`;
          return (
            <div
              key={key}
              data-testid={`dataset-resource-${index}`}
              className={cn(
                'group flex min-w-0 items-center gap-1.5 pl-2 pr-1 text-badge',
                preview ? 'min-h-[72px] py-1' : 'h-[26px]',
                active ? 'bg-active text-fg' : selected ? 'bg-raised text-fg' : 'text-dim hover:bg-raised',
              )}
            >
              <button
                type="button"
                disabled={busy}
                aria-label={name}
                aria-pressed={active}
                title={`${name} · ${group.length} 个框`}
                onClick={() => selectAnnotation(mark.id)}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left disabled:opacity-40"
              >
                {preview ? <img src={mark.image} alt={`${name}预览`} loading="lazy" draggable={false}
                  className="h-16 w-20 shrink-0 object-contain bg-canvas" />
                  : <ImageIcon className="size-3 shrink-0 text-faint" strokeWidth={1.75} />}
                <span className="min-w-0 flex-1 truncate">{name}</span>
                <span className="shrink-0 tabular-nums text-faint">{group.length}</span>
              </button>
              {confirmingThis ? (
                <>
                  <span className="shrink-0 text-[10px] text-failed">删 {group.length} 个框？</span>
                  <button
                    type="button"
                    data-testid="dataset-resource-confirm"
                    aria-label="确认删除图片"
                    title="确认删除"
                    onClick={() => removeImage(key)}
                    className="grid size-4 shrink-0 place-items-center rounded-sm text-failed hover:bg-failed/20"
                  >
                    <Check className="size-3" strokeWidth={2.25} />
                  </button>
                  <button
                    type="button"
                    aria-label="取消删除"
                    title="取消"
                    onClick={() => setConfirming(null)}
                    className="grid size-4 shrink-0 place-items-center rounded-sm text-dim hover:bg-raised hover:text-fg"
                  >
                    <X className="size-3" strokeWidth={2} />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  data-testid={`dataset-resource-delete-${index}`}
                  aria-label={`删除图片 ${index + 1}`}
                  title="删除这张图片和它的全部标注"
                  disabled={busy}
                  onClick={() => setConfirming(key)}
                  className="grid size-5 shrink-0 place-items-center rounded-sm text-faint opacity-0 hover:text-failed focus-visible:opacity-100 group-hover:opacity-100 disabled:hidden"
                >
                  <Trash2 className="size-3" strokeWidth={1.75} />
                </button>
              )}
            </div>
          );
        })}
        {takes.map((take, index) => (
          <button
            key={take.id}
            type="button"
            disabled={busy}
            aria-pressed={activeTakeId === take.id}
            onClick={() => selectTake(take.id)}
            className="mt-1 flex h-[26px] min-w-0 items-center gap-1.5 rounded-sm pl-2 pr-1 text-left text-badge text-dim hover:bg-raised disabled:opacity-40"
          >
            <span className="min-w-0 flex-1 truncate">{take.label || `录像 ${index + 1}`}</span>
          </button>
        ))}
      </div>
    </aside>
  );
}

/**
 * AI 识别对话框的薄兼容包装：调用方还是传整个 dialog 对象。
 * 新代码请直接用 `DatasetResourcesView`。
 */
export function DatasetResources({ dialog }: { dialog: YoloDialogModel }): ReactNode {
  return (
    <DatasetResourcesView
      marks={dialog.marks}
      snapshot={dialog.snapshot}
      selectedMarkId={dialog.selectedMarkId}
      selectAnnotation={dialog.selectAnnotation}
      setMarks={dialog.setMarks}
      takes={dialog.takes}
      activeTakeId={dialog.activeTakeId}
      selectTake={dialog.selectTake}
      busy={dialog.recording || dialog.running || dialog.playing || dialog.assistBusy || dialog.projectBusy}
    />
  );
}
