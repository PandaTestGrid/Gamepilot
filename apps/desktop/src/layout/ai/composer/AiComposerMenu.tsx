/** Unified composer menu for the plus button and slash commands. */
import { Check } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';

import { cn } from '@/lib/utils';
import type { SlashCommandItem } from './use-slash-commands';

export function AiComposerMenu({
  id,
  menuRef,
  items,
  activeIndex,
  onHover,
  onSelect,
}: {
  readonly id: string;
  readonly menuRef: RefObject<HTMLDivElement | null>;
  readonly items: readonly SlashCommandItem[];
  readonly activeIndex: number;
  readonly onHover: (index: number) => void;
  readonly onSelect: (item: SlashCommandItem) => void;
}): ReactNode {
  return (
    <div
      ref={menuRef}
      id={id}
      role="menu"
      aria-label="会话指令"
      data-testid="ai-composer-menu"
      className="absolute right-2 bottom-[calc(100%+0.5rem)] left-2 z-30 mx-auto max-h-72 max-w-3xl overflow-y-auto border border-line bg-panel p-1"
    >
      {items.map((item, index) => (
        <button
          key={item.id}
          type="button"
          role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
          aria-checked={item.checked}
          id={`ai-composer-option-${item.id}`}
          onMouseEnter={() => onHover(index)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onSelect(item)}
          className={cn(
            'flex min-h-8 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-badge transition-colors disabled:opacity-60',
            index === activeIndex ? 'bg-raised text-fg' : 'text-dim hover:bg-raised hover:text-fg',
          )}
        >
          <item.Icon className="size-4 shrink-0 text-brand" strokeWidth={1.75} />
          <span className="shrink-0 font-medium text-fg">{item.title}</span>
          <span className="min-w-0 flex-1 truncate text-[10px] text-faint">{item.description}</span>
          {item.checked ? (
            <Check className="size-3.5 shrink-0 text-brand" />
          ) : null}
        </button>
      ))}
    </div>
  );
}
