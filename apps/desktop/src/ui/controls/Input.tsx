import type { ComponentProps } from 'react';
import { clsx as cn } from 'clsx';

export type InputProps = ComponentProps<'input'>;

export function Input({ className, ...props }: InputProps) {
  return <input {...props} className={cn('gp-input h-6 min-w-0 rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg focus:border-brand focus:outline-none disabled:opacity-40', className)} />;
}
