/**
 * 2D / 3D 标注左侧竖栏的统一按钮：与工作流左侧模块栏（折叠态）同一风格——
 * 带细边框的小方块、图标 3.5、悬停描边转品牌色；选中态品牌色描边 + 浅底。
 */
import type { ButtonHTMLAttributes, ReactNode } from 'react';

import { cn } from '@/lib/utils';

export const RAIL_ICON = 'size-3.5';

export function RailButton({
  label,
  title,
  active,
  tone = 'default',
  className,
  children,
  ...rest
}: {
  /** 可访问名称；title 缺省时也作为悬停提示。 */
  readonly label: string;
  readonly title?: string;
  /** 传了才是切换按钮（带 aria-pressed）。 */
  readonly active?: boolean;
  /** primary：主操作（品牌色）；danger：删除类；recording：录制中。 */
  readonly tone?: 'default' | 'primary' | 'danger' | 'recording';
  readonly children: ReactNode;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title' | 'aria-label' | 'children'>): ReactNode {
  return (
    <button
      type="button"
      aria-label={label}
      title={title ?? label}
      aria-pressed={active}
      className={cn(
        'grid size-7 shrink-0 place-items-center rounded-sm border transition-colors disabled:pointer-events-none disabled:opacity-35',
        active
          ? 'border-brand/60 bg-brand/15 text-brand'
          : tone === 'primary'
            ? 'border-brand/50 bg-canvas text-brand hover:bg-brand/15'
            : tone === 'danger'
              ? 'border-line bg-canvas text-dim hover:border-failed/50 hover:bg-failed/10 hover:text-failed'
              : tone === 'recording'
                ? 'border-failed/60 bg-failed/10 text-failed'
                : 'border-line bg-canvas text-dim hover:border-brand/50 hover:bg-raised hover:text-fg',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

/** 竖栏分组分隔线（与模块栏一致）。 */
export function RailDivider(): ReactNode {
  return <div aria-hidden className="my-0.5 h-px w-4 shrink-0 bg-line" />;
}
