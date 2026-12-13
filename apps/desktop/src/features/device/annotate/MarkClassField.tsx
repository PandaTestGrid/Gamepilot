/**
 * 标注行的类别：默认是文字（点击选中这个框），点铅笔才变输入框；回车/失焦保存，Esc 取消。
 */
import { Pencil } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { cn } from '@/lib/utils';

export function MarkClassField({
  id,
  index,
  label,
  selected = false,
  onSelect,
  onCommit,
}: {
  readonly id: string;
  readonly index: number;
  readonly label: string;
  readonly selected?: boolean;
  readonly onSelect?: () => void;
  readonly onCommit: (next: string) => void;
}): ReactNode {
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <input
        autoFocus
        data-testid={`yolo-mark-class-${id}`}
        aria-label={`示例 ${index + 1} 类别`}
        defaultValue={label}
        onFocus={(event) => event.currentTarget.select()}
        onBlur={(event) => {
          const next = event.target.value.trim();
          setEditing(false);
          if (next && next !== label) onCommit(next);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.value = label;
            event.currentTarget.blur();
          }
        }}
        className="h-6 min-w-0 flex-1 rounded-sm border border-brand bg-canvas px-1.5 text-badge text-fg focus:outline-none"
      />
    );
  }
  return (
    <>
      <button
        type="button"
        data-testid={`yolo-mark-select-${id}`}
        aria-label={`选中标注 ${index + 1}`}
        aria-pressed={selected}
        onClick={onSelect}
        className={cn(
          'h-6 min-w-0 flex-1 truncate text-left text-badge',
          selected ? 'text-brand' : 'text-dim hover:text-fg',
        )}
      >
        {label}
      </button>
      <button
        type="button"
        data-testid={`yolo-mark-edit-${id}`}
        aria-label={`编辑示例 ${index + 1} 类别`}
        title="改类别"
        onClick={() => setEditing(true)}
        className="grid size-6 shrink-0 place-items-center rounded-sm text-faint opacity-0 hover:bg-raised hover:text-fg group-hover:opacity-100 focus-visible:opacity-100"
      >
        <Pencil className="size-3" strokeWidth={1.75} />
      </button>
    </>
  );
}
