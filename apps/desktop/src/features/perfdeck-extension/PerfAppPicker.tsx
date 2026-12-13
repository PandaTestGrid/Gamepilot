import { Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { cn } from '@/lib/utils';
import { filterApps } from './app-filter';
import type { PerfApp } from './types';

/**
 * App field with the same list as the screen's 「启动应用」: name on top, package below, searchable.
 * Typing a package that is not in the list still works (the field is the value).
 */
export function PerfAppPicker({
  apps,
  appId,
  disabled,
  onApp,
}: {
  apps: PerfApp[];
  appId: string;
  disabled: boolean;
  onApp: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [dirty, setDirty] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  const rows = useMemo(() => (dirty ? filterApps(apps, query) : apps), [apps, dirty, query]);
  const known = apps.find((app) => app.id === appId);
  const shown = open ? query : known?.name ? `${known.name} · ${appId}` : appId;

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent): void => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);

  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [active, open]);

  const choose = (id: string): void => {
    onApp(id);
    setOpen(false);
    input.current?.blur();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Escape') {
      setOpen(false);
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((index) => (rows.length ? (index + step + rows.length) % rows.length : 0));
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const row = dirty ? rows[active] : undefined;
      choose(row ? row.id : query.trim() || appId);
    }
  };

  return (
    <div ref={root} className="relative min-w-40 flex-1">
      <Search className="pointer-events-none absolute left-1.5 top-1.5 size-3 text-faint" />
      <input
        ref={input}
        aria-label="应用包名"
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        value={shown}
        disabled={disabled}
        placeholder="应用名或包名"
        spellCheck={false}
        className="gp-input h-6 w-full min-w-0 rounded-sm border border-line bg-canvas pl-6 pr-1.5 text-badge text-fg focus:border-brand focus:outline-none disabled:opacity-40"
        onFocus={(event) => {
          setQuery(appId);
          setDirty(false);
          setActive(0);
          setOpen(true);
          event.currentTarget.select();
        }}
        onChange={(event) => {
          setQuery(event.target.value);
          setDirty(true);
          setActive(0);
          setOpen(true);
          onApp(event.target.value.trim());
        }}
        onKeyDown={onKeyDown}
      />
      {open && !disabled && rows.length > 0 ? (
        <ul
          ref={list}
          role="listbox"
          aria-label="应用列表"
          className="absolute left-0 top-full z-20 mt-1 max-h-72 w-full min-w-64 overflow-auto rounded-sm border border-line bg-panel py-1 shadow-lg"
        >
          {rows.map((app, index) => (
            <li
              key={app.id}
              role="option"
              aria-selected={app.id === appId}
              data-active={dirty && index === active}
              className={cn(
                'flex min-h-9 cursor-pointer flex-col justify-center px-3 py-1 hover:bg-raised',
                dirty && index === active && 'bg-raised',
                app.id === appId && 'text-brand',
              )}
              onPointerDown={(event) => {
                event.preventDefault();
                choose(app.id);
              }}
            >
              <span className={cn('truncate text-body', app.id === appId ? 'text-brand' : 'text-fg')}>{app.name || app.id}</span>
              {app.name ? <span className="truncate text-badge text-dim">{app.id}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
