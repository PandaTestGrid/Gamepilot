/**
 * AI 标注右栏的列表样式，对齐左侧「工作区」面板：
 * 标题栏 h-7 + 底边线、行高 26px、展开箭头 size-3、当前行深灰底、操作悬停才出现。
 */
import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

/** 区块标题栏（同「工作区」标题栏）。 */
export const PANEL_HEADER = 'flex h-7 shrink-0 items-center gap-0.5 border-b border-line pl-2 pr-1';
export const PANEL_TITLE = 'min-w-0 flex-1 truncate text-badge font-medium text-fg';
/** 标题栏 / 行尾的小图标按钮。 */
export const PANEL_ICON =
  'grid size-6 shrink-0 place-items-center rounded-sm text-dim hover:bg-raised hover:text-fg disabled:opacity-40';
/** 树形列表的一行（同工作区行）。 */
export const TREE_ROW = 'group flex h-[26px] w-full min-w-0 items-center gap-1.5 px-2 text-left text-badge';

/** 可折叠区块：摘要行就是一行树节点（箭头 + 名称），展开后内容缩进到名称下。 */
export function PanelDisclosure({
  title,
  open,
  hidden = false,
  children,
}: {
  readonly title: string;
  readonly open?: boolean;
  /** 摘要行不显示（内容仍在，用于不需要折叠的场景）。 */
  readonly hidden?: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <details className={cn('group/disclosure min-w-0', !hidden && 'border-b border-line')} open={open}>
      <summary
        className={cn(
          hidden
            ? 'hidden'
            : cn(TREE_ROW, 'cursor-pointer list-none text-fg hover:bg-raised [&::-webkit-details-marker]:hidden'),
        )}
      >
        <ChevronRight
          aria-hidden
          className="size-3 shrink-0 text-faint transition-transform group-open/disclosure:rotate-90"
        />
        {title}
      </summary>
      <div className="flex flex-col gap-3 pb-3 pl-7 pr-3 pt-1">{children}</div>
    </details>
  );
}
