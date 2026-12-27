import { type ReactNode } from 'react';

import { cn } from '@/lib/utils';
import { Button } from '@/ui/controls';
import { type DotTone } from '@/types';
import { DockPanelHeader, UndockedPanelContent } from '@/layout/docking/DockPanelChrome';

export type { DotTone };

/** 面板壳：28px 面板头 + 内容区。扁平化——1px 描边分层，不用卡片、不用阴影。 */
export function PanelShell({
  title,
  titleExtra,
  tabStrip,
  tabs,
  actions,
  children,
  footer,
  className,
}: {
  title: ReactNode;
  /** 紧跟标题之后的轻量入口（例如画面面板头的「添加设备」）。 */
  titleExtra?: ReactNode;
  /**
   * 标题行上面独立的一行标签条（画面面板头：编辑器标签那样的两排布局，
   * 上排是「画面」标题 + 设备标签，下排只留功能按钮）。为空时不占高度。
   */
  tabStrip?: ReactNode;
  /**
   * 有标签条时**占掉标题的位置**（IDE 编辑器那样：一栏里开着好几份东西，
   * 标题让位给"现在开的是哪一份"）。标签多了横向滚，不换行、不压缩。
   */
  tabs?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}): ReactNode {
  const titleRow = (
    <div
      className={cn(
        'flex min-h-7 shrink-0 border-b border-line',
        // 有独立标签条时，下方功能行用更深的 canvas，标签条本身用 panel（见 ScreenPane 的 tabStrip）
        tabStrip && 'bg-canvas',
        tabs ? 'items-stretch' : 'flex-wrap items-center gap-x-1 gap-y-0.5 px-2 py-0.5',
      )}
    >
      {tabs ? (
        <>
          {tabs}
          {actions ? (
            <div className="flex shrink-0 items-center gap-0.5 self-center px-2 py-0.5">{actions}</div>
          ) : null}
        </>
      ) : (
        <>
          {title !== null ? <span className="shrink-0 px-2 text-panelhead font-medium">{title}</span> : null}
          {titleExtra ? <div className="min-w-0 flex-1">{titleExtra}</div> : <div className="min-w-2 flex-1" />}
          {actions}
        </>
      )}
    </div>
  );
  return (
    // h-full 是关键：没有确定高度时，flex-1 的内容区在自动高度容器里会塌成 0
    // （内容区全是绝对定位元素，撑不起高度）——画面栏"只剩一条边框线"就是这么来的
    <section className={cn('flex h-full min-h-0 flex-col bg-panel', className)}>
      {/*
        头部必须能换行：面板拖窄时按钮不换行就会被挤成一列竖排文字
        （截图里「框选/点选/多开」被压成"框 选"两行就是这个原因）。
        min-h-7 保证窄的时候长高，宽的时候还是 28px。
        tabStrip 存在时上面多一行独立标签条（标题 + 设备标签），下面这行只留功能按钮。
      */}
      <DockPanelHeader>
        {tabStrip ? (
          <div className="flex flex-col">
            {tabStrip}
            {titleRow}
          </div>
        ) : (
          titleRow
        )}
      </DockPanelHeader>
      {/*
        内容区必须同时有 flex-1 + min-h-0：画面栏里全是绝对定位元素（img absolute inset-0），
        它的"内容最小高度"是 0，只给 flex-1 会被 flex 压缩到 0 高度——用户看到的就是一条边框线。
        再套一层 h-full，保证子元素的 h-full 有确定的参照高度。
      */}
      <div className="min-h-0 flex-1 overflow-hidden">
        <div className="h-full min-h-0">
          <UndockedPanelContent>{children}</UndockedPanelContent>
        </div>
      </div>
      {footer}
    </section>
  );
}

/** IDE 风格：仅图标、约 22×22，用于面板头右侧工具组 */
export function IconGhostButton({
  children,
  onClick,
  active,
  title,
  disabled,
  testId,
  label,
  pressed,
}: {
  children: ReactNode;
  onClick?: () => void;
  active?: boolean;
  title?: string;
  disabled?: boolean;
  testId?: string;
  /** 无可见文字时给读屏/测试用的名字 */
  label?: string;
  /** 有 aria-pressed 语义的开关（播放/检测/录制） */
  pressed?: boolean;
}): ReactNode {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      title={title}
      disabled={disabled}
      className={cn(
        'flex size-[22px] shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg',
        active && 'bg-active text-fg',
        disabled && 'cursor-not-allowed opacity-40 hover:bg-transparent hover:text-dim',
      )}
    >
      {children}
    </button>
  );
}

export function GhostButton({
  type = 'button',
  children,
  onClick,
  active,
  title,
  disabled,
  testId,
  label,
  pressed,
}: {
  children: ReactNode;
  onClick?: () => void;
  active?: boolean;
  title?: string;
  disabled?: boolean;
  testId?: string;
  label?: string;
  pressed?: boolean;
  type?: 'button' | 'submit' | 'reset';
}): ReactNode {
  return (
    <Button
      type={type}
      variant="ghost"
      active={active}
      data-testid={testId}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      title={title}
      disabled={disabled}
    >
      {children}
    </Button>
  );
}

const TONE_CLASS: Record<DotTone, string> = {
  confirmed: 'bg-confirmed',
  pending: 'bg-pending',
  failed: 'bg-failed',
  idle: 'bg-idle',
};

/** 状态一律用 6px 色点表达，禁止彩色背景块（DESIGN.md §4.0）。 */
export function StatusDot({ tone, className }: { tone: DotTone; className?: string }): ReactNode {
  return <span className={cn('size-1.5 shrink-0 rounded-full', TONE_CLASS[tone], className)} />;
}

export function ToolbarButton({
  children,
  onClick,
  active,
  title,
  disabled,
}: {
  children: ReactNode;
  onClick?: () => void;
  active?: boolean;
  title?: string;
  disabled?: boolean;
}): ReactNode {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      disabled={disabled}
      className={cn(
        'flex h-6 items-center gap-1.5 rounded-sm px-2 hover:bg-raised',
        active && 'bg-raised text-brand',
        disabled && 'cursor-not-allowed opacity-40 hover:bg-transparent',
      )}
    >
      {children}
    </button>
  );
}

export function VDivider(): ReactNode {
  return <span className="mx-1 h-4 w-px shrink-0 bg-line" />;
}
