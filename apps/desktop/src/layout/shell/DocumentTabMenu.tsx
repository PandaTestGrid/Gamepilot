import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

type TabEntry = { element: HTMLElement; close: () => void };
const TabMenuContext = createContext<{ entries: Map<symbol, TabEntry>; open: (key: symbol, x: number, y: number) => void } | null>(null);

export function useDocumentTabMenu(close: () => void) {
  const context = useContext(TabMenuContext);
  const element = useRef<HTMLDivElement>(null);
  const key = useRef(Symbol());
  useEffect(() => {
    if (!context || !element.current) return;
    const id = key.current;
    context.entries.set(id, { element: element.current, close });
    return () => { context.entries.delete(id); };
  }, [context, close]);
  return { ref: element, onContextMenu: (event: React.MouseEvent) => {
    if (!context) return;
    event.preventDefault(); event.stopPropagation();
    context.open(key.current, event.clientX, event.clientY);
  }, onKeyDown: (event: React.KeyboardEvent) => {
    if (!context || !(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return;
    event.preventDefault(); event.stopPropagation();
    const rect = element.current!.getBoundingClientRect();
    context.open(key.current, rect.left, rect.bottom);
  } };
}

export function DocumentTabMenuProvider({ children }: { children: ReactNode }): ReactNode {
  const [entries] = useState(() => new Map<symbol, TabEntry>());
  const [menu, setMenu] = useState<{ key: symbol; x: number; y: number } | null>(null);
  const popup = useRef<HTMLDivElement>(null);
  const dismiss = (focus = false): void => {
    if (focus && menu) entries.get(menu.key)?.element.focus();
    setMenu(null);
  };
  useEffect(() => {
    if (!menu) return;
    popup.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const outside = (event: PointerEvent): void => { if (!popup.current?.contains(event.target as Node)) setMenu(null); };
    const close = (): void => setMenu(null);
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', close);
    document.addEventListener('scroll', close, true);
    return () => { document.removeEventListener('pointerdown', outside); window.removeEventListener('resize', close); document.removeEventListener('scroll', close, true); };
  }, [menu]);
  const ordered = [...entries.entries()].sort((a, b) => a[1].element.compareDocumentPosition(b[1].element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  const index = ordered.findIndex(([key]) => key === menu?.key);
  const items = [
    { label: '关闭', targets: ordered.filter(([key]) => key === menu?.key) },
    { label: '关闭其他标签', targets: ordered.filter(([key]) => key !== menu?.key) },
    { label: '关闭右侧标签', targets: ordered.slice(index + 1) },
    { label: '关闭全部标签', targets: ordered },
  ];
  return <TabMenuContext.Provider value={{ entries, open: (key, x, y) => setMenu({ key, x, y }) }}>
    {children}
    {menu && createPortal(<div ref={popup} role="menu" aria-label="标签操作"
      style={{ left: Math.max(8, Math.min(menu.x, window.innerWidth - 200)), top: Math.max(8, Math.min(menu.y, window.innerHeight - 144)) }}
      className="fixed z-[100] w-48 rounded-sm border border-line bg-panel py-1 text-body text-fg shadow-lg"
      onContextMenu={event => event.preventDefault()}
      onKeyDown={event => {
        const buttons = [...popup.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); dismiss(true); }
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          event.preventDefault();
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
          buttons[next]?.focus();
        }
      }}>
      {items.map(item => <button key={item.label} role="menuitem" type="button" disabled={!item.targets.length}
        className="flex h-8 w-full items-center px-3 text-left hover:bg-raised focus:bg-raised focus:outline-none disabled:text-faint disabled:hover:bg-transparent"
        onClick={() => {
          // Inactive documents first: closing the selected tab last lets existing
          // neighbour-selection logic choose among the remaining documents.
          const targets = [...item.targets].sort((a, b) => Number(a[1].element.getAttribute('aria-selected') === 'true') - Number(b[1].element.getAttribute('aria-selected') === 'true'));
          dismiss();
          targets.forEach(([, entry]) => entry.close());
        }}>{item.label}</button>)}
    </div>, document.body)}
  </TabMenuContext.Provider>;
}
