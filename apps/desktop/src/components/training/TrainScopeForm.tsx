/**
 * 「训练范围」紧凑选择区：数据来源（工作流）+ 训练类别。
 *
 * 只有勾选的数据参与训练；长说明收进标题旁的 ⓘ tooltip，避免大段文字。
 */
import { Info } from 'lucide-react';
import type { ReactNode } from 'react';

import type { DatasetPreview } from '@/lib/rpc';

const checkClass = 'size-3 shrink-0 accent-[var(--brand)]';
const linkClass =
  'text-[10px] text-faint underline-offset-2 hover:text-fg hover:underline disabled:opacity-40';

function ListHeader({
  title,
  allTestId,
  noneTestId,
  disabled,
  onAll,
}: {
  readonly title: string;
  readonly allTestId: string;
  readonly noneTestId: string;
  readonly disabled: boolean;
  readonly onAll: (all: boolean) => void;
}): ReactNode {
  return (
    <div className="flex shrink-0 items-center justify-between gap-2">
      <span className="text-badge text-fg">{title}</span>
      <span className="flex items-center gap-2">
        <button
          type="button"
          data-testid={allTestId}
          disabled={disabled}
          onClick={() => onAll(true)}
          className={linkClass}
        >
          全选
        </button>
        <button
          type="button"
          data-testid={noneTestId}
          disabled={disabled}
          onClick={() => onAll(false)}
          className={linkClass}
        >
          全不选
        </button>
      </span>
    </div>
  );
}

export function TrainScopeForm({
  preview,
  selectedSources,
  selectedClasses,
  busy,
  stacked = false,
  onToggleSource,
  onAllSources,
  onToggleClass,
  onAllClasses,
}: {
  readonly preview: DatasetPreview;
  readonly selectedSources: readonly string[];
  readonly selectedClasses: readonly string[];
  readonly busy: boolean;
  readonly stacked?: boolean;
  readonly onToggleSource: (workflow: string) => void;
  readonly onAllSources: (all: boolean) => void;
  readonly onToggleClass: (label: string) => void;
  readonly onAllClasses: (all: boolean) => void;
}): ReactNode {
  const sources = preview.sources ?? [];
  const classes = preview.classes;
  const selected = new Set(selectedSources);
  const selectedLabels = new Set(selectedClasses);
  const hasData = (label: string): boolean =>
    sources.some((source) => selected.has(source.workflow) && source.classes.includes(label));

  return (
    <section data-testid="train-scope" className={`flex min-w-0 flex-col gap-2 ${stacked ? 'min-h-0 flex-1' : ''}`}>
      <div className="flex items-center gap-1">
        <span className="text-body font-medium text-fg">训练范围</span>
        <span
          className="inline-flex size-3.5 items-center justify-center text-faint"
          title="只训练勾选范围；调试用的工作流/类别请取消勾选"
          aria-label="只训练勾选范围；调试数据请取消勾选"
        >
          <Info className="size-3" strokeWidth={1.75} />
        </span>
      </div>

      <div className={stacked ? 'flex min-h-0 flex-1 flex-col gap-3' : 'grid grid-cols-1 gap-3 sm:grid-cols-2'}>
        <div className="flex min-w-0 shrink-0 flex-col gap-1">
          <ListHeader
            title="数据来源"
            allTestId="train-sources-all"
            noneTestId="train-sources-none"
            disabled={busy || sources.length === 0}
            onAll={onAllSources}
          />
          {sources.length === 0 ? (
            <p className="text-[10px] text-faint">还没有可用的工作流来源</p>
          ) : (
            <ul data-testid="train-source-list" className="flex max-h-40 flex-col overflow-y-auto">
              {sources.map((source, index) => (
                <li key={source.path}>
                  <label className="flex min-h-6 items-center gap-1.5 text-badge text-dim">
                    <input
                      type="checkbox"
                      data-testid={`train-source-${index}`}
                      className={checkClass}
                      checked={selected.has(source.workflow)}
                      disabled={busy}
                      onChange={() => onToggleSource(source.workflow)}
                    />
                    <span className="min-w-0 flex-1 truncate text-fg" title={source.workflow}>
                      {source.workflow}
                    </span>
                    <span className="shrink-0 text-[10px] text-faint">{source.examples} 框</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className={`flex min-w-0 flex-col gap-1 ${stacked ? 'min-h-0 flex-1' : ''}`}>
          <ListHeader
            title="训练类别"
            allTestId="train-classes-all"
            noneTestId="train-classes-none"
            disabled={busy || classes.length === 0}
            onAll={onAllClasses}
          />
          {classes.length === 0 ? (
            <p className="text-[10px] text-faint">还没有可训练的类别</p>
          ) : (
            <ul data-testid="train-class-list" className={`flex flex-col overflow-y-auto ${stacked ? 'min-h-0 flex-1' : 'max-h-40'}`}>
              {classes.map((item) => (
                <li key={item.label}>
                  <label className="flex min-h-6 items-center gap-1.5 text-badge text-dim">
                    <input
                      type="checkbox"
                      data-testid={`train-class-${item.label}`}
                      className={checkClass}
                      checked={selectedLabels.has(item.label)}
                      disabled={busy}
                      onChange={() => onToggleClass(item.label)}
                    />
                    <span className="min-w-0 flex-1 truncate text-fg" title={item.label}>
                      {item.label}
                    </span>
                    <span className="shrink-0 text-[10px] text-faint">
                      {item.images}/{item.boxes}
                    </span>
                    {selectedLabels.has(item.label) && !hasData(item.label) ? (
                      <span
                        data-testid={`train-class-empty-${item.label}`}
                        className="shrink-0 text-[10px] text-pending"
                        title="该类别当前无数据"
                      >
                        无数据
                      </span>
                    ) : null}
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {selected.size === 0 ? (
        <p data-testid="train-scope-hint" className="text-[10px] text-failed">
          至少勾选一个工作流来源
        </p>
      ) : selectedLabels.size === 0 ? (
        <p data-testid="train-scope-hint" className="text-[10px] text-failed">
          至少勾选一个训练类别
        </p>
      ) : null}
    </section>
  );
}
