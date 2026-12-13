import { Eye, EyeOff, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';

import { PANEL_HEADER, PANEL_ICON, PANEL_TITLE } from '@/features/device/controls/panel-styles';
import type { ExampleMark } from '@/features/device/yolo/dialog/types';
import { cn } from '@/lib/utils';

interface DatasetAnnotationListProps {
  readonly marks: readonly ExampleMark[];
  readonly classes: readonly string[];
  readonly nested?: boolean;
  readonly frameMarks?: readonly ExampleMark[];
  readonly selectedMarkId?: string | null;
  readonly onJumpToMark?: (id: string) => void;
  readonly setMarkClass: (id: string, next: string) => void;
  readonly toggleMark: (id: string) => void;
  readonly removeMark: (id: string) => void;
}

/** Current-frame annotations only: the resource browser owns image navigation. */
export function DatasetAnnotationList({
  marks, classes, nested = false, frameMarks = marks, selectedMarkId, onJumpToMark, setMarkClass, toggleMark, removeMark,
}: DatasetAnnotationListProps): ReactNode {
  const annotations = marks.filter((mark) => mark.sample === false);
  const options = [...new Set([...classes, ...annotations.map((mark) => mark.label)]
    .map((name) => name.trim()).filter(Boolean))];

  return (
    <section aria-label="当前帧标注" className="flex min-w-0 flex-col">
      {!nested ? <div className={PANEL_HEADER}>
        <h3 className={PANEL_TITLE}>标注</h3>
        {annotations.length > 0 ? <span className="text-badge tabular-nums text-dim">{annotations.length}</span> : null}
      </div> : null}
      <ul aria-label="当前帧标注列表" className="min-w-0">
        {annotations.map((mark) => (
          <li
            key={mark.id}
            data-testid={`dataset-annotation-${mark.id}`}
            className={cn(
              'flex h-8 min-w-0 items-center gap-1 px-1',
              selectedMarkId === mark.id ? 'bg-active' : 'hover:bg-raised',
            )}
          >
            <button
              type="button"
              aria-label={`选择标注 ${frameMarks.findIndex((item) => item.id === mark.id) + 1}`}
              aria-pressed={selectedMarkId === mark.id}
              onClick={() => onJumpToMark?.(mark.id)}
              className="flex h-6 shrink-0 items-center gap-1.5 rounded-sm px-1 text-badge text-dim hover:text-fg focus-visible:outline focus-visible:outline-brand"
            >
              <span aria-hidden className="size-2 shrink-0 rounded-sm" style={{ backgroundColor: mark.color }} />
              <span className="tabular-nums">{frameMarks.findIndex((item) => item.id === mark.id) + 1}</span>
            </button>
            <select
              aria-label={`标注 ${frameMarks.findIndex((item) => item.id === mark.id) + 1} 类别`}
              value={mark.label.trim()}
              onFocus={() => onJumpToMark?.(mark.id)}
              onChange={(event) => setMarkClass(mark.id, event.target.value)}
              className="h-6 min-w-0 flex-1 rounded-sm border border-line bg-canvas px-1 text-badge text-fg focus:border-brand focus:outline-none"
            >
              {!mark.label.trim() ? <option value="">类别</option> : null}
              {options.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
            <button
              type="button"
              aria-label={`${mark.enabled ? '隐藏' : '显示'}标注 ${frameMarks.findIndex((item) => item.id === mark.id) + 1}`}
              aria-pressed={mark.enabled}
              onClick={() => toggleMark(mark.id)}
              className={cn(PANEL_ICON, !mark.enabled && 'text-faint')}
            >
              {mark.enabled ? <Eye className="size-3.5" strokeWidth={1.75} /> : <EyeOff className="size-3.5" strokeWidth={1.75} />}
            </button>
            <button
              type="button"
              aria-label={`删除标注 ${frameMarks.findIndex((item) => item.id === mark.id) + 1}`}
              onClick={() => removeMark(mark.id)}
              className={cn(PANEL_ICON, 'hover:text-failed')}
            >
              <Trash2 className="size-3.5" strokeWidth={1.75} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
