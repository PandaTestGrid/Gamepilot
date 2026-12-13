import type { ComponentProps } from 'react';
import { clsx as cn } from 'clsx';

export type SelectProps = ComponentProps<'select'>;

export function Select({ className, ...props }: SelectProps) {
  return <select {...props} className={cn('gp-select h-6 min-w-0 rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg focus:border-brand focus:outline-none disabled:opacity-40', className)} />;
}
