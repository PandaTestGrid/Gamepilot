import { useMemo, useState } from 'react';
import type { AttachedInfo, ProcessInfo } from './types';

export function ProcessSidebar({
  processes,
  attached,
  loading,
  onRefresh,
  onAttach,
  onDetach,
}: {
  processes: ProcessInfo[];
  attached: AttachedInfo | null;
  loading: boolean;
  onRefresh: () => void;
  onAttach: (process: ProcessInfo) => void;
  onDetach: () => void;
}) {
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => {
    const key = query.trim().toLowerCase();
    if (!key) return processes;
    return processes.filter(
      (item) => item.name.toLowerCase().includes(key) || String(item.pid).includes(key),
    );
  }, [processes, query]);

  return (
    <aside className="flex w-56 shrink-0 min-h-0 flex-col border-r border-line bg-panel">
      <div className="flex items-center gap-2 border-b border-line px-2 py-2">
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索进程"
          className="gp-input min-w-0 flex-1"
        />
        <button type="button" className="gp-ghost" disabled={loading} onClick={onRefresh} title="刷新进程">
          刷新
        </button>
      </div>
      {attached ? (
        <div className="border-b border-line px-2 py-2 text-badge">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-fg" title={attached.name}>
              {attached.name}
            </span>
            <span className="text-faint">{attached.pid}</span>
            <button type="button" className="gp-ghost" onClick={onDetach}>
              断开
            </button>
          </div>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto py-1">
        {filtered.map((process) => (
          <button
            key={`${process.pid}:${process.name}`}
            type="button"
            className={`flex w-full items-center gap-2 px-2 py-1 text-left text-badge ${
              attached?.pid === process.pid ? 'bg-active text-fg' : 'text-dim hover:bg-raised hover:text-fg'
            }`}
            onClick={() => onAttach(process)}
          >
            <span className="min-w-0 flex-1 truncate" title={process.name}>
              {process.name}
            </span>
            <span className="shrink-0 text-faint">{process.pid}</span>
          </button>
        ))}
      </div>
    </aside>
  );
}
