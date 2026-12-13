/**
 * 策略节点右键菜单的渲染壳：portal 到 body，支持子菜单、置灰项与分隔线。
 *
 * 位置是屏幕坐标（React Flow 变换内 fixed 会错位，所以统一 portal 到 body）。
 * 二级菜单用于「添加子节点」：一级是分组，二级是具体类型。
 */
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type { PolicyMenuItem } from '@/features/policy/policy-context-menu';
import { cn } from '@/lib/utils';

export interface PolicyMenuAnchor {
  readonly screen: { readonly x: number; readonly y: number };
  readonly title: string;
}

const MENU_WIDTH = 220;
const ITEM_HEIGHT = 28;
const HEADER_HEIGHT = 26;

function menuHeight(items: readonly PolicyMenuItem[]): number {
  return HEADER_HEIGHT + items.length * ITEM_HEIGHT + 10;
}

function MenuList({
  items,
  onPick,
}: {
  readonly items: readonly PolicyMenuItem[];
  readonly onPick: (item: PolicyMenuItem) => void;
}): ReactNode {
  return (
    <div
      data-testid="policy-context-menu-list"
      className="w-[220px] rounded-sm border border-line bg-panel py-1 shadow-lg"
    >
      {items.map((item) => (
        <div key={item.key}>
          {item.divider ? <div className="my-1 h-px bg-line" /> : null}
          <button
            type="button"
            data-testid={`policy-menu-${item.key}`}
            data-disabled={item.disabled ? 'true' : undefined}
            aria-disabled={item.disabled ? true : undefined}
            disabled={item.disabled}
            title={item.hint ?? item.label}
            onClick={() => {
              onPick(item);
            }}
            className={cn(
              'flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-body transition-colors',
              item.disabled
                ? 'cursor-not-allowed text-faint opacity-50'
                : item.danger
                  ? 'text-failed hover:bg-failed/10'
                  : 'text-fg hover:bg-raised',
            )}
          >
            <span className="shrink-0 whitespace-nowrap font-medium">{item.label}</span>
            {item.hint ? (
              <span className="ml-auto min-w-0 truncate pl-2 text-badge text-faint">{item.hint}</span>
            ) : null}
            {item.submenu ? <span className="ml-auto shrink-0 text-badge text-faint">›</span> : null}
          </button>
        </div>
      ))}
    </div>
  );
}

export function PolicyContextMenu({
  anchor,
  items,
  onClose,
  menuLabel,
  onMenuReady,
}: {
  readonly anchor: PolicyMenuAnchor;
  readonly items: readonly PolicyMenuItem[];
  readonly onClose: () => void;
  readonly menuLabel?: string;
  readonly onMenuReady?: (element: HTMLDivElement | null) => void;
}): ReactNode {
  const root = useRef<HTMLDivElement>(null);
  const [openIndex, setOpenIndex] = useState<number | null>(null);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      if (!root.current?.contains(event.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  const height = menuHeight(items);
  const left = Math.max(8, Math.min(anchor.screen.x, window.innerWidth - MENU_WIDTH - 8));
  const top = Math.max(8, Math.min(anchor.screen.y, window.innerHeight - height - 8));
  const open = openIndex === null ? null : items[openIndex];
  const submenu = open?.submenu;
  const submenuHeight = submenu ? menuHeight(submenu) : 0;
  const submenuTop = Math.max(
    8,
    Math.min(top + HEADER_HEIGHT + (openIndex ?? 0) * ITEM_HEIGHT, window.innerHeight - submenuHeight - 8),
  );

  const pick = (item: PolicyMenuItem): void => {
    if (item.disabled) {
      return;
    }
    if (item.submenu) {
      setOpenIndex(items.indexOf(item));
      return;
    }
    item.onSelect?.();
    onClose();
  };

  return createPortal(
    <div
      ref={element => { root.current = element; onMenuReady?.(element); }}
      role={menuLabel ? 'menu' : undefined}
      aria-label={menuLabel}
      data-testid="policy-context-menu"
      className="fixed z-50"
      style={{ left, top }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="flex flex-col gap-1">
        <div>
          {anchor.title ? (
            <div className="mb-0.5 truncate px-2 py-0.5 text-badge text-faint">{anchor.title}</div>
          ) : null}
          <MenuList items={items} onPick={pick} />
        </div>
        {submenu ? (
          <div
            className="fixed"
            style={{ left: Math.max(8, left + MENU_WIDTH + 4), top: submenuTop }}
          >
            <MenuList items={submenu} onPick={pick} />
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
