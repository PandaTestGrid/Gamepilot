/** Compact two-state toggle for the call avatar. */
import type { ReactNode } from 'react';

import type { AvatarCharacter } from '@/lib/avatar/types';
import { cn } from '@/lib/utils';

const OPTIONS: readonly { value: AvatarCharacter; label: string }[] = [
  { value: 'pilot', label: '领航员' },
  { value: 'cat', label: '小猫' },
];

export function AiAvatarSwitch({
  value,
  onChange,
}: {
  readonly value: AvatarCharacter;
  readonly onChange: (next: AvatarCharacter) => void;
}): ReactNode {
  return (
    <div
      role="group"
      aria-label="对话形象"
      className="inline-flex shrink-0 items-center rounded-full border border-line bg-canvas p-0.5"
    >
      {OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            'h-5 rounded-full px-2 text-[10px] leading-none transition-colors focus-visible:outline-1 focus-visible:outline-brand',
            value === option.value
              ? 'bg-brand text-canvas'
              : 'text-dim hover:bg-raised hover:text-fg',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
