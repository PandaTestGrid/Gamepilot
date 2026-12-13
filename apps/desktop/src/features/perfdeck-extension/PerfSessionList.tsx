import { Download } from 'lucide-react';
import type { PerfSession } from './types';

function stamp(ns: number): string {
  if (!ns) return '—';
  const date = new Date(ns / 1e6);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const STATUS: Record<string, string> = {
  FINISHED: '完成',
  RUNNING: '进行中',
  CRASHED: '中断',
  RECOVERED: '已恢复',
};

/** Recent sessions from the collector's SQLite stores; export reuses them. Rendered inside the header popover. */
export function PerfSessionList({
  sessions,
  busy,
  onExport,
}: {
  sessions: PerfSession[];
  busy: boolean;
  onExport: (id: string) => void;
}) {
  return (
    <ul className="max-h-64 divide-y divide-line/60 overflow-auto" aria-label="历史会话">
      {sessions.slice(0, 10).map((session) => (
        <li key={session.id} className="flex items-center gap-2 px-2 py-1.5 text-badge">
          <span className="w-20 shrink-0 tabular-nums text-faint">{stamp(session.startedAt)}</span>
          <span className="min-w-0 flex-1 truncate text-fg" title={`${session.package} · ${session.caseName}`}>
            {session.package}
          </span>
          <span className="shrink-0 tabular-nums text-faint">{session.sampleCount}</span>
          <span className="w-10 shrink-0 text-right text-dim">{STATUS[session.status] ?? session.status}</span>
          <button
            type="button"
            aria-label={`导出 ${session.package}`}
            title="导出"
            disabled={busy}
            onClick={() => onExport(session.id)}
            className="flex size-5 shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Download className="size-3" />
          </button>
        </li>
      ))}
    </ul>
  );
}
