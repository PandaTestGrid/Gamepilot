import { useRef, useState } from 'react';

interface Props { label: string; value: number; min: number; max: number; step: number; onChange: (value: number) => void }
/** Drag vertically for precision; keyboard arrows and double-click entry remain available. */
export function DepthScrubValue({ label, value, min, max, step, onChange }: Props) {
  const drag = useRef<{ id: number; y: number; value: number } | null>(null);
  const [editing, setEditing] = useState(false);
  const precision = step < 1 ? 2 : 0;
  const displayValue = Number(value.toFixed(precision));
  const commit = (next: number) => { if (Number.isFinite(next)) onChange(Number(Math.max(min, Math.min(max, next)).toFixed(precision))); };
  return <label className="flex items-center justify-between gap-3 text-badge text-fg">
    <span>{label}</span>
    {editing ? <input autoFocus aria-label={label} type="number" min={min} max={max} step={step} defaultValue={displayValue} className="h-6 w-16 border border-accent bg-canvas px-1 tabular-nums" onBlur={event => { commit(Number(event.currentTarget.value)); setEditing(false); }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { event.currentTarget.value = String(value); setEditing(false); } }} /> :
      <button type="button" role="slider" aria-label={label} aria-valuenow={displayValue} aria-valuemin={min} aria-valuemax={max} title={`${label}：上下拖动，双击输入`} className="h-6 w-16 touch-none cursor-ns-resize select-none rounded-sm border border-line bg-canvas px-1 text-right tabular-nums hover:border-accent focus-visible:outline focus-visible:outline-accent"
        onDoubleClick={() => setEditing(true)} onKeyDown={event => { const direction = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowDown' || event.key === 'ArrowLeft' ? -1 : 0; if (direction) { event.preventDefault(); commit(value + direction * step * (event.shiftKey ? 10 : 1)); } if (event.key === 'Enter') setEditing(true); if (event.key === 'Home') commit(min); if (event.key === 'End') commit(max); }}
        onPointerDown={event => { if (event.button !== 0) return; event.preventDefault(); drag.current = { id: event.pointerId, y: event.clientY, value }; event.currentTarget.setPointerCapture(event.pointerId); }}
        onPointerMove={event => { const start = drag.current; if (start && start.id === event.pointerId) commit(start.value + Math.round((start.y - event.clientY) / 4) * step); }}
        onPointerUp={event => { if (drag.current?.id === event.pointerId) drag.current = null; }} onPointerCancel={() => { const start = drag.current; drag.current = null; if (start) commit(start.value); }} onLostPointerCapture={() => { drag.current = null; }}>
        {displayValue}
      </button>}
  </label>;
}
