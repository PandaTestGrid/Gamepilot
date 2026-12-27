import { useEffect, useState } from 'react';
import { errorText, memoryCall } from './api';

interface WindowTarget {
  pid: number;
  title: string;
  process: string;
  deviceId?: string;
}

interface ProcessTarget {
  pid: number;
  name: string;
}

interface TargetsResponse {
  windows: WindowTarget[];
  processes: ProcessTarget[];
}

export function TargetPicker({
  message,
  onAttach,
  onRetry,
  attaching,
}: {
  message: string;
  onAttach: (pid: number, name: string) => void;
  onRetry?: () => void;
  attaching: boolean;
}) {
  const [windows, setWindows] = useState<WindowTarget[]>([]);
  const [processes, setProcesses] = useState<ProcessTarget[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setLoading(true);
      setLoadError('');
      void memoryCall<TargetsResponse>('targets.list')
        .then((response) => {
          if (!active) return;
          setWindows(Array.isArray(response.windows) ? response.windows : []);
          setProcesses(Array.isArray(response.processes) ? response.processes : []);
        })
        .catch((cause: unknown) => {
          if (active) setLoadError(errorText(cause));
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    });
    return () => {
      active = false;
    };
  }, [refresh]);

  const term = query.trim().toLocaleLowerCase();
  const matches = (...fields: (string | number | undefined)[]): boolean =>
    !term || fields.some((field) => String(field ?? '').toLocaleLowerCase().includes(term));
  const shownWindows = windows.filter((item) => matches(item.title, item.process, item.pid));
  const shownProcesses = processes.filter((item) => matches(item.name, item.pid));

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-2 border-b border-line bg-panel px-3 py-2 text-badge">
        <span className="min-w-0 flex-1 truncate text-dim" title={message}>
          {message}
        </span>
        {onRetry ? (
          <button type="button" className="gp-ghost" disabled={attaching} onClick={onRetry}>
            重新跟随
          </button>
        ) : null}
        <button type="button" className="gp-ghost" disabled={loading || attaching} onClick={() => setRefresh((v) => v + 1)}>
          刷新
        </button>
      </div>
      {loadError ? (
        <div className="shrink-0 border-b border-line px-3 py-1.5 text-badge text-failed">{loadError}</div>
      ) : null}
      <div className="shrink-0 border-b border-line px-3 py-2">
        <input
          className="gp-input h-6 w-full"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索窗口或进程"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {shownWindows.length ? (
          <section>
            <div className="sticky top-0 z-10 border-b border-line bg-panel px-3 py-1 text-faint">窗口</div>
            <ul className="m-0 list-none p-0">
              {shownWindows.map((item) => (
                <li key={`${item.pid}:${item.title}`}>
                  <button
                    type="button"
                    disabled={attaching}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-badge hover:bg-raised disabled:opacity-50"
                    onClick={() => onAttach(item.pid, item.process)}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-fg">{item.title || item.process || `PID ${item.pid}`}</span>
                      <span className="block truncate text-faint">
                        {item.process || '未知进程'} · {item.pid}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {shownProcesses.length ? (
          <section>
            <div className="sticky top-0 z-10 border-b border-line bg-panel px-3 py-1 text-faint">进程</div>
            <ul className="m-0 list-none p-0">
              {shownProcesses.map((item) => (
                <li key={`${item.pid}:${item.name}`}>
                  <button
                    type="button"
                    disabled={attaching}
                    className="flex w-full items-center gap-2 px-3 py-1 text-left text-badge hover:bg-raised disabled:opacity-50"
                    onClick={() => onAttach(item.pid, item.name)}
                  >
                    <span className="min-w-0 flex-1 truncate text-fg">{item.name}</span>
                    <span className="shrink-0 font-mono text-faint">{item.pid}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {loading && !shownWindows.length && !shownProcesses.length ? (
          <div className="px-3 py-2 text-faint">读取中</div>
        ) : null}
        {term && !loading && !shownWindows.length && !shownProcesses.length ? (
          <div className="px-3 py-2 text-faint">未找到目标</div>
        ) : null}
      </div>
    </div>
  );
}
