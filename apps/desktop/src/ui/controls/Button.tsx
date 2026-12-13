import type { ComponentProps } from 'react';
import { clsx as cn } from 'clsx';

export type ButtonProps = ComponentProps<'button'> & {
  variant?: 'default' | 'ghost';
  active?: boolean;
};

/** The same compact native control in the host and extension React bundles. */
export function Button({
  variant = 'default',
  active = false,
  type = 'button',
  className,
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      type={type}
      className={cn(
        'gp-button',
        variant === 'ghost'
          ? 'gp-button--ghost flex h-5 shrink-0 items-center gap-1 rounded-sm px-1.5 text-badge whitespace-nowrap text-dim hover:bg-raised hover:text-fg'
          : 'flex h-6 items-center gap-1.5 rounded-sm px-2 hover:bg-raised',
        active && (variant === 'ghost' ? 'gp-button--active bg-active text-fg' : 'gp-button--active bg-raised text-brand'),
        props.disabled && (variant === 'ghost' ? 'cursor-not-allowed opacity-40 hover:bg-transparent hover:text-dim' : 'cursor-not-allowed opacity-40 hover:bg-transparent'),
        className,
      )}
    />
  );
}
