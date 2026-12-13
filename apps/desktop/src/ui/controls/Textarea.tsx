import type { ComponentProps } from 'react';
import { clsx as cn } from 'clsx';

export type TextareaProps = ComponentProps<'textarea'>;

export function Textarea({ className, ...props }: TextareaProps) {
  return <textarea {...props} className={cn('gp-textarea min-h-12 min-w-0 rounded-sm border border-line bg-canvas px-1.5 py-1 text-badge text-fg focus:border-brand focus:outline-none disabled:opacity-40', className)} />;
}
