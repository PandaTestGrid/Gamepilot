import type { ReactNode } from 'react';
import { IconGhostButton } from '@/layout/shell/PanelShell';

export function AndroidActionButton({ label, title, disabled, onClick, children, menu = false }: {
  label: string; title?: string; disabled?: boolean; onClick: () => void; children: ReactNode; menu?: boolean;
}): ReactNode {
  if (!menu) return <IconGhostButton label={label} title={title} disabled={disabled} onClick={onClick}>{children}</IconGhostButton>;
  return <button type="button" role="menuitem" title={title} disabled={disabled} onClick={onClick}
    className="flex min-h-8 w-full items-center gap-2 px-3 text-left text-body text-fg hover:bg-raised focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-40">
    {children}<span>{label}</span>
  </button>;
}
