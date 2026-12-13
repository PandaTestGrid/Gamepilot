import { ChevronRight, Loader2, Play } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { listAndroidApps, startAndroidApp, type AndroidApp } from '@/lib/rpc/android';
import { useSessionStore } from '@/stores/session.store';
import { useDismissOnOutside } from '@/lib/hooks/use-dismiss-on-outside';

export function AndroidLaunchMenu({ deviceId, menuOpen, onStarted }: {
  deviceId: string; menuOpen: boolean; onStarted: () => void;
}): ReactNode {
  const ready = useSessionStore((state) => Boolean(state.ready[deviceId]));
  const [expanded, setExpanded] = useState(false);
  const [apps, setApps] = useState<readonly AndroidApp[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [position, setPosition] = useState({ top: 8, left: 8 });
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const lock = useRef(false);
  const id = useId();
  const visible = menuOpen && expanded;
  useDismissOnOutside(visible, () => setExpanded(false), [trigger, panel], { restoreFocus: () => trigger.current?.focus(), onResize: true });
  useEffect(() => {
    if (!visible || !ready) return;
    let alive = true;
    void listAndroidApps(deviceId).then((result) => {
      if (!Array.isArray(result.apps)) throw new Error('引擎未返回应用列表');
      if (alive) setApps(result.apps);
    }).catch((reason: unknown) => { if (alive) setError(`读取应用失败：${String(reason)}`); });
    return () => { alive = false; };
  }, [visible, ready, deviceId, attempt]);
  const expand = (): void => {
    const rect = trigger.current?.getBoundingClientRect();
    if (rect) {
      const width = Math.min(288, window.innerWidth - 16);
      setPosition({ left: Math.max(8, rect.right + width + 4 <= window.innerWidth ? rect.right + 4 : rect.left - width - 4), top: Math.max(8, Math.min(rect.top, window.innerHeight - 320)) });
    }
    setApps(null);
    setError('');
    setQuery('');
    setExpanded(true);
  };
  const launch = async (app: AndroidApp): Promise<void> => {
    if (!ready || lock.current) return;
    lock.current = true;
    setBusy(app.packageName);
    setError('');
    try {
      await startAndroidApp(deviceId, app.packageName);
      setExpanded(false);
      onStarted();
    } catch (reason) { setError(`启动失败：${String(reason)}`); }
    finally { lock.current = false; setBusy(''); }
  };
  const filtered = (apps ?? []).filter((app) => `${app.name ?? ''} ${app.packageName}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  return <>
    <button ref={trigger} type="button" role="menuitem" aria-haspopup="menu" aria-controls={id} aria-expanded={visible} disabled={!ready}
      onClick={expand} onKeyDown={(event) => { if (event.key === 'ArrowRight') { event.preventDefault(); event.stopPropagation(); expand(); } }}
      className="flex min-h-8 w-full items-center gap-2 px-3 text-left text-body text-fg hover:bg-raised focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand disabled:opacity-40">
      <Play className="size-3" /><span className="flex-1">启动应用</span><ChevronRight className="size-3" />
    </button>
    {visible && createPortal(<div ref={panel} id={id} role="menu" aria-label="启动应用" data-android-submenu
      style={{ top: position.top, left: position.left, width: Math.min(288, window.innerWidth - 16) }}
      className="fixed z-[60] flex max-h-[min(360px,calc(100vh-16px))] flex-col rounded-sm border border-line bg-panel py-1"
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Escape' || event.key === 'ArrowLeft') { event.preventDefault(); event.stopPropagation(); setExpanded(false); trigger.current?.focus(); }
        if ((event.target as HTMLElement).tagName === 'INPUT') return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const items = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
          const index = items.indexOf(document.activeElement as HTMLButtonElement);
          items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
        }
      }}>
      <input autoFocus aria-label="搜索应用" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索应用名或包名" className="mx-2 mb-1 h-7 min-w-0 rounded-sm border border-line bg-canvas px-2 text-body text-fg outline-none focus-visible:border-brand" />
      {apps === null && !error && <span role="status" className="flex items-center gap-2 px-3 py-2 text-badge text-dim"><Loader2 className="size-3 animate-spin" />正在读取应用…</span>}
      {error && <div className="px-3 py-1"><p role="alert" className="break-words text-badge text-failed">{error}</p><button type="button" disabled={Boolean(busy)} onClick={() => { setError(''); setApps(null); setAttempt((value) => value + 1); }} className="text-badge text-brand">重新加载</button></div>}
      <div className="min-h-0 overflow-auto">
        {filtered.map((app) => <button key={app.packageName} type="button" role="menuitem" aria-label={app.name ? `${app.name} · ${app.packageName}` : app.packageName} disabled={Boolean(busy)} onClick={() => void launch(app)}
          className="flex min-h-9 w-full items-center gap-2 px-3 py-1 text-left hover:bg-raised focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand disabled:opacity-40">
          <span className="min-w-0 flex-1"><span className="block truncate text-body text-fg">{app.name || app.packageName}</span>{app.name && <span className="block truncate text-badge text-dim">{app.packageName}</span>}</span>
          {busy === app.packageName && <Loader2 className="size-3 animate-spin" />}
        </button>)}
      </div>
    </div>, document.body)}
  </>;
}
