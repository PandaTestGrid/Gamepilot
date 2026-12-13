/**
 * 「问题 (N)」折叠条：默认收起，展开显示 blockers + warnings；无问题显示「数据检查通过」。
 *
 * 次要信息不占主要视觉，避免弹窗像 demo。
 */
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

export function DatasetIssues({
  blockers,
  warnings,
}: {
  readonly blockers: readonly string[];
  readonly warnings: readonly string[];
}): ReactNode {
  const [open, setOpen] = useState(false);
  const count = blockers.length + warnings.length;

  if (count === 0) {
    return (
      <p data-testid="dataset-issues-ok" className="text-[10px] text-faint">
        数据检查通过
      </p>
    );
  }

  return (
    <div data-testid="dataset-issues" className="rounded-sm border border-line bg-raised/40">
      <button
        type="button"
        data-testid="dataset-issues-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-1 px-2 py-1 text-left text-badge text-dim hover:text-fg"
      >
        {open ? (
          <ChevronDown className="size-3 shrink-0" />
        ) : (
          <ChevronRight className="size-3 shrink-0" />
        )}
        <span className="flex-1">问题 ({count})</span>
        <span className="text-[10px] text-faint">{open ? '收起' : '展开'}</span>
      </button>
      {open ? (
        <ul data-testid="dataset-issues-list" className="flex flex-col gap-0.5 px-2 pb-1.5 text-[10px]">
          {blockers.map((item) => (
            <li key={item} className="text-failed">
              {item}
            </li>
          ))}
          {warnings.map((item) => (
            <li key={item} className="text-pending">
              {item}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
