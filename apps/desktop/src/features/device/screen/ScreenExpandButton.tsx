/**
 * 设备标签条右侧的展开按钮：把「画面」面板展开到占满停靠区（其他面板让位、状态保留），再点还原。
 * 类似编辑器里的最大化面板；系统窗口全屏仍是 F11 / 窗口菜单的事。
 */
import { Maximize, Minimize } from 'lucide-react';
import { type ReactNode } from 'react';

import { useDockExpand } from '@/layout/docking/dock-expand-context';
import { useDockPanelChrome } from '@/layout/docking/DockPanelChrome';

export function ScreenExpandButton(): ReactNode {
  const { panelId } = useDockPanelChrome();
  const { canExpand, expandedPanelId, toggleExpand } = useDockExpand();
  if (!canExpand || !panelId) return null;
  const expanded = expandedPanelId === panelId;
  const label = expanded ? '还原画面' : '展开画面';
  return (
    <button
      type="button"
      data-testid="screen-expand"
      aria-label={label}
      aria-pressed={expanded}
      title={label}
      onClick={() => toggleExpand(panelId)}
      className="ml-1 flex size-5 shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand"
    >
      {expanded ? (
        <Minimize className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
      ) : (
        <Maximize className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
      )}
    </button>
  );
}