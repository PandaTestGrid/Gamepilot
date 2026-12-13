/**
 * 左栏节点目录：按「控制节点 / 修饰节点 / 叶子节点」分组。
 *
 * 两种用法：点一下加到当前选中节点下；或者直接拖到画布上某个节点卡上作为它的子节点
 * （不用先选中那个节点）。运行中整栏置灰；当前选中的节点接不了子节点时，点击会被拦下并显示原因，
 * 但拖动仍然可用（可以拖到别的能接子节点的节点上）。
 */
import { type ReactNode } from 'react';

import { PolicyNodeIcon } from '@/features/policy/PolicyNodeIcon';
import { setPolicyDragType } from '@/lib/policy/policy-dnd';
import { POLICY_NODE_GROUPS } from '@/lib/policy/policy-meta';
import { cn } from '@/lib/utils';

export function PolicyPalette({
  onAdd,
  disabled = false,
  blockedReason = null,
}: {
  onAdd: (type: string) => void;
  disabled?: boolean;
  /** 结构上不能加子节点时的原因（显示在左栏顶部，同时置灰所有按钮） */
  blockedReason?: string | null;
}): ReactNode {
  const blocked = disabled || Boolean(blockedReason);
  const hint = blockedReason ?? (disabled ? '运行中不能改策略' : null);

  return (
    <div
      className="flex h-full min-h-0 w-40 shrink-0 flex-col gap-2 overflow-auto border-r border-line bg-panel/60 px-2 py-2"
      data-testid="policy-palette"
    >
      {hint ? (
        <div
          data-testid="policy-palette-hint"
          className="rounded-sm border border-line bg-canvas px-1.5 py-1 text-[10px] leading-snug text-faint"
        >
          {hint}
        </div>
      ) : null}
      {POLICY_NODE_GROUPS.map((group) => (
        <div key={group.label}>
          <div className="mb-1 text-[10px] font-medium text-faint">{group.label}</div>
          <div className="flex flex-col gap-0.5">
            {group.items.map((item) => (
              <button
                key={item.type}
                type="button"
                disabled={disabled}
                draggable={!disabled}
                aria-disabled={blocked || undefined}
                title={blocked ? (hint ?? undefined) : item.hint}
                aria-label={`添加${item.label}`}
                onClick={() => {
                  if (!blocked) {
                    onAdd(item.type);
                  }
                }}
                onDragStart={(event) => {
                  if (disabled) {
                    event.preventDefault();
                    return;
                  }
                  setPolicyDragType(event.dataTransfer, item.type);
                }}
                className={cn(
                  'flex h-6 items-center gap-1.5 rounded-sm border border-transparent px-1.5 text-left text-badge text-dim hover:border-line hover:bg-raised hover:text-fg',
                  'focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand',
                  blocked && 'cursor-not-allowed opacity-40 hover:border-transparent hover:bg-transparent hover:text-dim',
                )}
              >
                <PolicyNodeIcon type={item.type} className="size-3.5 shrink-0 text-faint" />
                <span className="truncate">{item.label}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
