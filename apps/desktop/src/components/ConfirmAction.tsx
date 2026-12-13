import { useEffect, useId, useRef } from 'react';
import { createRoot } from 'react-dom/client';

interface ConfirmOptions {
  readonly message: string;
  readonly title?: string;
  readonly confirmLabel?: string;
}

let pending = false;

/** Business confirmations stay inside the app; concurrent requests fail closed. */
export function confirmAction({ message, title = '确认放弃修改？', confirmLabel = '放弃修改并继续' }: ConfirmOptions): Promise<boolean> {
  if (pending) return Promise.resolve(false);
  pending = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  return new Promise<boolean>(resolve => {
    const finish = (accepted: boolean): void => {
      root.unmount();
      host.remove();
      pending = false;
      resolve(accepted);
    };
    root.render(<Confirmation message={message} title={title} confirmLabel={confirmLabel} onResolve={finish} />);
  });
}

const BUTTON = 'h-8 rounded-sm border border-line bg-raised px-3 text-body text-fg hover:bg-active focus-visible:outline-2 focus-visible:outline-brand';

// This component is intentionally private to the imperative confirmation entry point.
// eslint-disable-next-line react-refresh/only-export-components
function Confirmation({ message, title, confirmLabel, onResolve }: Required<ConfirmOptions> & { readonly onResolve: (accepted: boolean) => void }) {
  const root = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const messageId = useId();
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    // Inert the other application roots while this modal owns focus.
    const siblings = [...document.body.children].filter(element => element instanceof HTMLElement && element !== root.current?.parentElement) as HTMLElement[];
    const states = siblings.map(element => element.inert);
    siblings.forEach(element => { element.inert = true; });
    cancel.current?.focus();
    return () => {
      siblings.forEach((element, index) => { element.inert = states[index]!; });
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  return <div ref={root} className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/40 p-4"
    onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Escape') { event.preventDefault(); onResolve(false); }
      if (event.key !== 'Tab') return;
      const buttons = root.current?.querySelectorAll<HTMLButtonElement>('button');
      const first = buttons?.[0], last = buttons?.[buttons.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }}>
    <div role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={messageId}
      className="flex max-h-full w-96 max-w-full flex-col gap-4 overflow-y-auto rounded-sm border border-line bg-panel p-4">
      <h3 id={titleId} className="text-body font-medium text-fg">{title}</h3>
      <p id={messageId} className="break-words text-body text-dim">{message}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <button ref={cancel} type="button" className={BUTTON} onClick={() => onResolve(false)}>取消</button>
        <button type="button" className={`${BUTTON} text-brand`} onClick={() => onResolve(true)}>{confirmLabel}</button>
      </div>
    </div>
  </div>;
}
