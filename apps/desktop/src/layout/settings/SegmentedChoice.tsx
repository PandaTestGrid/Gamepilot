/** Compact segmented selector used by the voice-model settings cards. */
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

export interface SegmentedChoiceOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly testId?: string;
  readonly disabled?: boolean;
}

export function SegmentedChoice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly value: T;
  readonly options: readonly SegmentedChoiceOption<T>[];
  readonly onChange: (value: T) => void;
}): ReactNode {
  return (
    <div role="group" aria-label={label} className="flex w-full rounded-sm border border-line bg-canvas p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          data-testid={option.testId}
          aria-pressed={option.value === value}
          disabled={option.disabled}
          onClick={() => onChange(option.value)}
          className={cn(
            'h-6 min-w-0 flex-1 rounded-sm px-2 text-badge transition-colors',
            option.value === value
              ? 'bg-active text-fg'
              : 'text-dim hover:bg-raised hover:text-fg',
            option.disabled && 'cursor-not-allowed opacity-40',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
