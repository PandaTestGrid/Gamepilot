import type { LucideIcon } from 'lucide-react';

export function MapEditorIconButton({ icon: Icon, label, active, disabled, onClick }: {
  icon: LucideIcon; label: string; active?: boolean; disabled?: boolean; onClick: () => void;
}) {
  return <button type="button" title={label} aria-label={label} aria-pressed={active} disabled={disabled} onClick={onClick}
    className={`inline-flex size-7 shrink-0 items-center justify-center rounded-sm border transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-30 ${active ? 'border-brand/40 bg-brand/15 text-brand' : 'border-transparent text-dim hover:bg-raised hover:text-fg'}`}>
    <Icon className="size-3.5" aria-hidden="true" /><span className="sr-only">{label}</span>
  </button>;
}
export function MapEditorDivider() { return <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-line" />; }
