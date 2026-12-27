import { forwardRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';

export function GhostButton({
  type = 'button', children, onClick, active, title, disabled, testId, label, pressed,
}: {
  children: ReactNode; onClick?: () => void; active?: boolean; title?: string; disabled?: boolean;
  testId?: string; label?: string; pressed?: boolean; type?: 'button' | 'submit' | 'reset';
}): ReactNode {
  return (
    <button
      type={type}
      data-testid={testId}
      aria-label={label}
      aria-pressed={pressed}
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`gp-ghost${active ? ' is-active' : ''}`}
    >
      {children}
    </button>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...props }, ref) {
    return <input ref={ref} {...props} className={`gp-input ${className ?? ''}`} />;
  },
);

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>): ReactNode {
  return <select {...props} className={`gp-select ${className ?? ''}`} />;
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>): ReactNode {
  return <textarea {...props} className={`gp-input ${className ?? ''}`} />;
}

export function Button({
  className,
  variant: _variant,
  active: _active,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; active?: boolean }): ReactNode {
  return <button type="button" {...props} className={`gp-ghost ${className ?? ''}`} />;
}
