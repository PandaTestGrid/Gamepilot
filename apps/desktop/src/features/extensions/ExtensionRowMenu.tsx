import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Settings } from 'lucide-react';

export interface ExtensionMenuItem {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
}

export function ExtensionRowMenu({
  name,
  items,
  open: controlledOpen,
  onOpenChange,
}: {
  name: string;
  items: ExtensionMenuItem[];
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}): ReactNode {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const open = controlledOpen ?? uncontrolledOpen;

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent): void => {
      if (!container.current?.contains(event.target as Node)) {
        if (onOpenChange) onOpenChange(false);
        else setUncontrolledOpen(false);
      }
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open, onOpenChange]);

  return (
    <div
      ref={container}
      className="relative shrink-0"
    >
      <button
        type="button"
        className="extm-icon-btn"
        aria-label={`管理 ${name}`}
        title="管理"
        aria-expanded={open}
        onClick={() => {
          if (onOpenChange) onOpenChange(!open);
          else setUncontrolledOpen((value) => !value);
        }}
      >
        <Settings size={14} strokeWidth={1.6} />
      </button>
      {open ? (
        <div className="extm-menu" role="menu">
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              className={item.danger ? 'is-danger' : undefined}
              onClick={() => {
                item.onSelect();
                if (onOpenChange) onOpenChange(false);
                else setUncontrolledOpen(false);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
