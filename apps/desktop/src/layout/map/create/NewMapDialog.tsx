import { useEffect, useId, useRef, useState } from 'react';
import { NAV_BUTTON, NAV_FIELD } from '../../nav-common/navigation-theme';

export function NewMapDialog({ defaultName, onConfirm, onCancel }: {
  readonly defaultName: string;
  readonly onConfirm: (name: string) => void;
  readonly onCancel: () => void;
}) {
  const [name, setName] = useState(defaultName);
  const titleId = useId();
  const fieldId = useId();
  const root = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    input.current?.focus();
    input.current?.select();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  return <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
    <form ref={root} role="dialog" aria-modal="true" aria-labelledby={titleId}
      className="flex w-80 max-w-full flex-col gap-4 rounded-sm border border-line bg-panel p-4"
      onSubmit={event => { event.preventDefault(); if (name.trim()) onConfirm(name.trim()); }}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Escape') { event.preventDefault(); onCancel(); }
        if (event.key !== 'Tab') return;
        const controls = root.current?.querySelectorAll<HTMLElement>('input, button:not(:disabled)');
        if (!controls?.length) return;
        const first = controls[0], last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }}>
      <h2 id={titleId} className="text-body font-medium text-fg">新建地图</h2>
      <label htmlFor={fieldId} className="flex flex-col gap-2 text-badge text-dim">地图名称
        <input ref={input} id={fieldId} value={name} required className={NAV_FIELD} onChange={event => setName(event.target.value)} />
      </label>
      <div className="flex justify-end gap-2">
        <button type="button" className={NAV_BUTTON} onClick={onCancel}>取消</button>
        <button type="submit" disabled={!name.trim()} className={`${NAV_BUTTON} text-brand`}>创建地图</button>
      </div>
    </form>
  </div>;
}
