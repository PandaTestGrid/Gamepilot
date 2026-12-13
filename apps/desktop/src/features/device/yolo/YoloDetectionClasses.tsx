import { useState, type ReactNode } from 'react';

/** Detection filters are independent of the workflow recognizer name. */
export function YoloDetectionClasses({ classes, selected, onChange, disabled = false }: {
  readonly classes: readonly string[];
  readonly selected: readonly string[];
  readonly onChange?: (classes: readonly string[]) => void;
  readonly disabled?: boolean;
}): ReactNode {
  const [query, setQuery] = useState('');
  const available = [...new Set(classes)];
  const checked = new Set(selected);
  const selectedCount = available.filter((label) => checked.has(label)).length;
  const normalized = query.trim().toLocaleLowerCase();
  const visible = available.filter((label) => label.toLocaleLowerCase().includes(normalized));
  return <div data-testid="yolo-class-select" role="group" aria-label="模型类别" className="flex min-w-0 flex-col gap-1.5">
    <div className="flex min-h-6 items-center justify-between gap-2 text-badge">
      {available.length ? <span className="text-dim tabular-nums">已选 {selectedCount} / {available.length}</span> : <span />}
      <div className="flex shrink-0 items-center gap-2">
        <button type="button" disabled={disabled || !available.length} onClick={() => onChange?.(available)}
          className="h-6 text-dim hover:text-fg focus-visible:outline-1 focus-visible:outline-brand disabled:opacity-40">全选</button>
        <button type="button" disabled={disabled || !available.length} onClick={() => onChange?.([])}
          className="h-6 text-dim hover:text-fg focus-visible:outline-1 focus-visible:outline-brand disabled:opacity-40">全不选</button>
      </div>
    </div>
    <input type="search" aria-label="搜索模型类别" placeholder="搜索类别" value={query} onChange={(event) => setQuery(event.target.value)}
      className="h-7 w-full min-w-0 rounded-sm border border-line bg-canvas px-2 text-body text-fg focus:border-brand focus:outline-none" />
    <ul aria-label="检测类别" className="flex max-h-48 min-h-0 flex-col overflow-y-auto overscroll-contain">
      {visible.map((label) => <li key={label}>
        <label className="flex min-h-6 min-w-0 cursor-pointer items-center gap-2 px-1 text-body text-fg hover:bg-raised">
          <input type="checkbox" checked={checked.has(label)} disabled={disabled} className="size-3 shrink-0 accent-[var(--brand)]"
            onChange={(event) => onChange?.(available.filter((item) => item === label ? event.target.checked : checked.has(item)))} />
          <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
        </label>
      </li>)}
    </ul>
    {normalized && !visible.length ? <span role="status" className="text-badge text-dim">无匹配类别</span> : null}
  </div>;
}
