import type { ComponentProps } from 'react';
import { clsx as cn } from 'clsx';

export type ButtonProps = ComponentProps<'button'> & {
  variant?: 'default' | 'ghost' | 'primary' | 'outline';
  active?: boolean;
};

const VARIANT_CLASS = {
  default: 'flex h-6 items-center gap-1.5 rounded-sm px-2 hover:bg-raised',
  ghost: 'gp-button--ghost flex h-5 shrink-0 items-center gap-1 rounded-sm px-1.5 text-badge whitespace-nowrap text-dim hover:bg-raised hover:text-fg',
  primary: 'gp-button--primary inline-flex min-h-6 items-center justify-center gap-1 rounded-sm border border-transparent bg-primary px-2 text-badge font-medium text-primary-foreground enabled:hover:bg-primary/85',
  outline: 'gp-button--outline inline-flex min-h-6 items-center justify-center gap-1 rounded-sm border border-line bg-panel px-2 text-badge text-fg enabled:hover:bg-raised',
} satisfies Record<NonNullable<ButtonProps['variant']>, string>;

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
        VARIANT_CLASS[variant],
        (variant === 'primary' || variant === 'outline') &&
          'focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-40',
        active && (variant === 'ghost' ? 'gp-button--active bg-active text-fg' : 'gp-button--active bg-raised text-brand'),
        props.disabled && variant === 'default' && 'cursor-not-allowed opacity-40 hover:bg-transparent',
        props.disabled && variant === 'ghost' && 'cursor-not-allowed opacity-40 hover:bg-transparent hover:text-dim',
        className,
      )}
    />
  );
}
