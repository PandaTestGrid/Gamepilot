/**
 * Jev 左栏积木目录：问题 / 动作 / 停止三组。
 *
 * 交互：单击追加到画布末尾，也可以直接拖到画布上（指针拖放，见 `JevBlockDrag`）。
 * 运行中整栏置灰并给原因，不让人点了再吃一条错误。
 * 外层由 `JevPanel` 的 Panel 负责宽度 / 收起；这里只排内容。
 */
import { Ban, LayoutGrid, ListChecks, MousePointerClick, MoveRight, Octagon, Timer } from 'lucide-react';
import { type ReactNode } from 'react';

import { useJevBlockDrag } from '@/features/jev/JevBlockDrag';
import { JEV_PALETTE_GROUPS } from '@/features/jev/jev-labels';
import type { JevBlockPreset } from '@/lib/jev/jev-compile';
import { cn } from '@/lib/utils';

const PRESET_ICONS: Readonly<Record<JevBlockPreset, ReactNode>> = {
  'choice-question': <ListChecks className="size-3.5 shrink-0" />,
  'noul-question': <Ban className="size-3.5 shrink-0" />,
  tap: <MousePointerClick className="size-3.5 shrink-0" />,
  swipe: <MoveRight className="size-3.5 shrink-0" />,
  wait: <Timer className="size-3.5 shrink-0" />,
  stop: <Octagon className="size-3.5 shrink-0" />,
};

export function JevPalette({
  onAdd,
  onLoadMatch3,
  disabled = false,
}: {
  onAdd: (preset: JevBlockPreset) => void;
  onLoadMatch3: () => void;
  disabled?: boolean;
}): ReactNode {
  const { beginBlockPointerDrag, consumeDragClick } = useJevBlockDrag();
  const hint = disabled ? '运行中不能改积木' : null;
  return (
    <div
      className="flex h-full min-h-0 w-full flex-col gap-3 overflow-auto px-2 py-2"
      data-testid="jev-palette"
    >
      {hint ? (
        <div
          data-testid="jev-palette-hint"
          className="rounded-sm border border-line bg-canvas px-1.5 py-1 text-[10px] leading-snug text-faint"
        >
          {hint}
        </div>
      ) : null}
      {JEV_PALETTE_GROUPS.map((group) => (
        <div key={group.label}>
          <div className="mb-1 text-[10px] font-medium text-faint">{group.label}</div>
          <div className="flex flex-col gap-0.5">
            {group.items.map((item) => (
              <button
                key={item.preset}
                type="button"
                disabled={disabled}
                aria-label={`添加${item.label}`}
                title={disabled ? hint ?? undefined : `${item.label}：单击添加，或拖到画布`}
                onPointerDown={(event) => {
                  if (!disabled) {
                    beginBlockPointerDrag(item.preset, item.label, event);
                  }
                }}
                onClick={() => {
                  if (disabled || consumeDragClick()) {
                    return;
                  }
                  onAdd(item.preset);
                }}
                className={cn(
                  'flex h-7 items-center gap-1.5 rounded-sm border border-transparent px-1.5 text-left text-badge text-dim hover:border-line hover:bg-raised hover:text-fg',
                  'cursor-grab active:cursor-grabbing',
                  'focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand',
                  disabled &&
                    'cursor-not-allowed opacity-40 hover:border-transparent hover:bg-transparent hover:text-dim',
                )}
              >
                <span className="shrink-0 text-faint">{PRESET_ICONS[item.preset]}</span>
                <span className="truncate">{item.label}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
      <div className="mt-auto border-t border-line pt-2">
        <div className="mb-1 text-[10px] font-medium text-faint">模板</div>
        <button
          type="button"
          disabled={disabled}
          aria-label="载入消消乐模板"
          onClick={onLoadMatch3}
          className={cn(
            'flex h-7 w-full items-center gap-1.5 rounded-sm border border-line px-1.5 text-left text-badge text-dim hover:border-line-strong hover:bg-raised hover:text-fg',
            disabled && 'cursor-not-allowed opacity-40 hover:bg-transparent hover:text-dim',
          )}
        >
          <LayoutGrid className="size-3.5 shrink-0 text-faint" />
          <span className="truncate">消消乐</span>
        </button>
      </div>
    </div>
  );
}
