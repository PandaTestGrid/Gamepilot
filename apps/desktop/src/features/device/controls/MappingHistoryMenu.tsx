import { ChevronRight, History } from 'lucide-react';
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { listDatasets, type DatasetSummary } from '@/lib/rpc/datasets';
import { useDemoReviewStore } from '@/stores/demoReview.store';

export function MappingHistoryMenu({ onSelect, portalRef }: { readonly onSelect: () => void; readonly portalRef?: RefObject<HTMLDivElement | null> }): ReactNode {
  const [open, setOpen] = useState(false);
  const [datasets, setDatasets] = useState<DatasetSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const keyboardOpen = useRef(false);

  useEffect(() => {
    if (open && !loading && keyboardOpen.current) {
      menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
      keyboardOpen.current = false;
    }
  }, [open, loading, datasets]);

  useLayoutEffect(() => {
    if (!open) return;
    const place = (): void => {
      const bounds = root.current?.getBoundingClientRect();
      if (!bounds) return;
      const width = Math.min(240, window.innerWidth - 16);
      const height = Math.min(menu.current?.offsetHeight || 288, window.innerHeight - 16);
      setPosition({
        left: Math.max(8, Math.min(bounds.right + width + 4 > window.innerWidth - 8 ? bounds.left - width - 4 : bounds.right + 4, window.innerWidth - width - 8)),
        top: Math.max(8, Math.min(bounds.top, window.innerHeight - height - 8)),
      });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open, loading, datasets]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void listDatasets().then(
      ({ datasets: items }) => {
        if (!active) return;
        setDatasets(items.filter((item) => item.count > 0).sort((a, b) => b.startedAt - a.startedAt));
        setLoading(false);
      },
      (reason: unknown) => {
        if (!active) return;
        setError(reason instanceof Error ? reason.message : String(reason));
        setLoading(false);
      },
    );
    return () => { active = false; };
  }, [open]);

  const openMenu = (): void => {
    setLoading(true);
    setError(null);
    setOpen(true);
  };
  const close = (): void => {
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    <div ref={root} className="relative ml-auto shrink-0">
      <button
        ref={trigger}
        type="button"
        aria-label="录制历史"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => open ? close() : openMenu()}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
            event.preventDefault();
            keyboardOpen.current = true;
            if (!open) openMenu();
            else menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
          }
        }}
        className="flex h-6 items-center gap-1 rounded-sm px-1 text-body text-dim hover:bg-raised hover:text-fg"
      >
        <History className="size-3" />
        历史
        <ChevronRight className="size-3" />
      </button>
      {open ? createPortal(
        <div
          ref={(element) => { menu.current = element; if (portalRef) portalRef.current = element; }}
          style={position}
          role="menu"
          aria-label="录制历史"
          aria-busy={loading}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              const entries = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
              const index = entries.indexOf(document.activeElement as HTMLButtonElement);
              const next = (index + (event.key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length;
              entries[next]?.focus();
            }
            if (event.key === 'Escape' || event.key === 'ArrowLeft') {
              event.preventDefault();
              event.stopPropagation();
              close();
            }
          }}
          className="fixed z-[100] max-h-[min(18rem,calc(100vh-16px))] w-60 max-w-[calc(100vw-16px)] overflow-auto rounded-sm border border-line bg-panel p-1"
        >
          {loading ? <div role="status" className="px-2 py-1 text-body text-dim">加载中…</div> : null}
          {error ? <div role="alert" className="px-2 py-1 text-body text-failed">{error}</div> : null}
          {!loading && !error ? datasets.map((item) => (
            <button
              key={item.datasetId}
              type="button"
              role="menuitem"
              onClick={() => {
                useDemoReviewStore.setState({ open: true, datasets });
                void useDemoReviewStore.getState().selectDataset(item.datasetId);
                onSelect();
              }}
              className="flex min-h-8 w-full flex-col items-start rounded-sm px-2 py-1 text-left text-body hover:bg-raised focus:bg-raised focus:outline-none"
            >
              <span className="w-full truncate text-fg">{item.task || item.datasetId}</span>
              <span className="text-badge text-dim">
                {new Date(item.startedAt * 1000).toLocaleString()} · {item.count} 帧
              </span>
            </button>
          )) : null}
        </div>, document.body,
      ) : null}
    </div>
  );
}
