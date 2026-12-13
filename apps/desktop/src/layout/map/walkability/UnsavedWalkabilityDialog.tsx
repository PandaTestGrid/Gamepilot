import { useEffect, useId, useRef } from 'react';
import { NAV_BUTTON } from '../../nav-common/navigation-theme';

export function UnsavedWalkabilityDialog({ busy, error, onSave, onDiscard, onCancel, finish = false, saveDisabled = false }: {
  busy: boolean; error: string; onSave: () => void; onDiscard: () => void; onCancel: () => void;
  finish?: boolean; saveDisabled?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const errorId = useId();
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    root.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  return <div data-testid="unsaved-walkability-backdrop" className="absolute inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
    onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}
    onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!busy) onCancel(); }
      if (event.key !== 'Tab') return;
      const buttons = root.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
      if (!buttons?.length) { event.preventDefault(); root.current?.focus(); return; }
      const first = buttons[0], last = buttons[buttons.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }}>
    <div ref={root} role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={error ? errorId : undefined} aria-busy={busy} tabIndex={-1}
      className="flex max-h-full w-96 max-w-full flex-col gap-4 overflow-y-auto rounded-sm border border-line bg-panel p-4">
      <h3 id={titleId} className="text-body font-medium text-fg">{finish ? '通行区域尚未保存' : '通行区域有未保存修改'}</h3>
      {error ? <p id={errorId} role="alert" className="break-words text-badge text-failed">{error}</p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" disabled={busy} className={NAV_BUTTON} onClick={onCancel}>{finish ? '继续编辑' : '取消'}</button>
        <button type="button" disabled={busy} className={NAV_BUTTON} onClick={onDiscard}>{finish ? '放弃修改' : '不保存，继续'}</button>
        <button type="button" disabled={busy || saveDisabled} className={`${NAV_BUTTON} text-brand`} onClick={onSave}>{finish ? '保存并完成' : busy ? '保存中…' : '保存并继续'}</button>
      </div>
    </div>
  </div>;
}
