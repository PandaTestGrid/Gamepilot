/**
 * IDE 式面板标签（Cursor / VS Code）：整条等高、竖线分隔，选中项与下方内容区同色并「盖住」头部分割线。
 */
import { X } from 'lucide-react';
import { type ReactNode } from 'react';

import { RunBusySpinner, RunLiveDot } from '@/layout/shell/RunBusySpinner';
import { cn } from '@/lib/utils';
import { DocumentTabMenuProvider, useDocumentTabMenu } from './DocumentTabMenu';

export function PanelTabList({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}): ReactNode {
  return (
    <DocumentTabMenuProvider><div
      role="tablist"
      className={cn(
        'flex h-7 min-w-0 flex-1 items-stretch overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
        className,
      )}
    >
      {children}
    </div></DocumentTabMenuProvider>
  );
}

export function PanelTab({
  active,
  label,
  icon,
  fullTitle,
  onSelect,
  onClose,
  onCancelClose,
  closeTitle,
  busy = false,
  live = false,
  liveHint,
  confirming = false,
  onLabelPointerDown,
  dataWorkflowRoot,
}: {
  active: boolean;
  label: string;
  /** 类型图标（工作流按类型给不同图标，像代码编辑器按文件类型上图标） */
  icon?: ReactNode;
  fullTitle?: string;
  onSelect: () => void;
  onClose: () => void;
  onCancelClose?: () => void;
  closeTitle: string;
  /** 切工作流时当前标签转圈，和 Cursor 标签 loading 一样 */
  busy?: boolean;
  /** 这份工作流还在设备上跑（切走之后也要看得见） */
  live?: boolean;
  /** 运行提示（例如「运行中 · MuMu」）；缺省就是「运行中」 */
  liveHint?: string;
  /** 运行中关标签：先确认，再关 */
  confirming?: boolean;
  /** 标签标题上的指针按下：工作流标签用它拖出独立窗口 */
  onLabelPointerDown?: (event: React.PointerEvent<HTMLButtonElement>) => void;
  /** 工作流标签对应的目录（标签拖拽排序/拆出窗口用） */
  dataWorkflowRoot?: string;
}): ReactNode {
  const contextMenu = useDocumentTabMenu(onClose);
  const hint = [fullTitle ?? label, live ? (liveHint ?? '运行中') : null].filter(Boolean).join('\n');
  return (
    <div
      {...contextMenu}
      role="tab"
      tabIndex={0}
      aria-selected={active}
      aria-busy={busy || live || undefined}
      title={hint}
      data-workflow-root={dataWorkflowRoot}
      className={cn(
        // 带类型图标时给标签多留一点宽度，否则「策略」这种两字标签会被 ✕ 挤成省略号
        icon ? 'min-w-[5.75rem]' : 'min-w-[4.5rem]',
        'group relative flex shrink-0 items-stretch border-r border-line/70',
        confirming ? 'max-w-[16rem]' : 'max-w-[10rem]',
        active ? 'bg-canvas text-fg' : 'bg-panel text-dim hover:bg-raised/40 hover:text-fg',
      )}
    >
      {active ? (
        <span className="pointer-events-none absolute inset-x-0 -bottom-px z-10 h-px bg-canvas" aria-hidden />
      ) : null}
      <button
        type="button"
        role="presentation"
        tabIndex={-1}
        className="flex min-w-0 flex-1 items-center gap-1 px-2.5 py-0 text-left text-badge leading-7"
        onClick={onSelect}
        onPointerDown={onLabelPointerDown}
      >
        {icon ? <span className="flex shrink-0 items-center">{icon}</span> : null}
        {busy ? <RunBusySpinner className="text-faint" /> : live ? <RunLiveDot /> : null}
        <span className="min-w-0 truncate">{label}</span>
      </button>
      {confirming ? (
        <div className="flex shrink-0 items-stretch text-badge">
          <button
            type="button"
            data-testid="workflow-tab-confirm-close"
            title="关闭标签（运行仍会继续）"
            aria-label="确认关闭运行中的标签"
            className="px-1.5 text-brand hover:bg-raised/80"
            onClick={(event) => {
              event.stopPropagation();
              onClose();
            }}
          >
            关闭
          </button>
          <button
            type="button"
            data-testid="workflow-tab-cancel-close"
            title="取消"
            aria-label="取消关闭标签"
            className="px-1.5 text-dim hover:bg-raised/80 hover:text-fg"
            onClick={(event) => {
              event.stopPropagation();
              onCancelClose?.();
            }}
          >
            取消
          </button>
        </div>
      ) : (
        <button
          type="button"
          title={closeTitle}
          aria-label={closeTitle}
          className={cn(
            'flex w-6 shrink-0 items-center justify-center text-faint hover:bg-raised/80 hover:text-fg',
            active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
          )}
          onClick={(event) => {
            event.stopPropagation();
            onClose();
          }}
        >
          <X className="size-3" strokeWidth={2} />
        </button>
      )}
    </div>
  );
}
