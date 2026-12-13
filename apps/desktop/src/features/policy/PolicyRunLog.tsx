/**
 * 行为树「运行日志」：贴在画布正下方，显示 `policy_started / policy_node_status / policy_stopped`
 * 的时间、节点名、状态/耗时与失败原因；运行开始时自动展开，停止后自动收起。
 *
 * 行数据由 `lib/policy/policy-log.ts` 从事件流整理（这里只排版，不碰 store）。
 */
import { ChevronDown, ChevronRight } from 'lucide-react';
import { type ReactNode, useState } from 'react';

import type { PolicyLogRow } from '@/lib/policy/policy-log';
import { cn } from '@/lib/utils';

function timeOf(ts: number): string {
  return new Date(ts * 1000).toLocaleTimeString('zh-CN', { hour12: false });
}

function PolicyLogLine({ row }: { readonly row: PolicyLogRow }): ReactNode {
  return (
    <div className="flex min-w-0 items-baseline gap-1.5 rounded-sm px-0.5 hover:bg-raised/60">
      <span className="shrink-0 tabular-nums text-faint">{timeOf(row.ts)}</span>
      <span className={cn('w-14 shrink-0', row.error ? 'text-failed' : 'text-faint')}>{row.label}</span>
      {row.node ? <span className="w-24 shrink-0 truncate text-dim">{row.node}</span> : <span className="w-24 shrink-0" />}
      {row.ms > 0 ? <span className="shrink-0 tabular-nums text-faint">{row.ms}ms</span> : null}
      <span
        className={cn('min-w-0 truncate', row.error ? 'text-failed' : 'text-faint')}
        title={row.error ?? row.message}
      >
        {row.error ?? row.message}
      </span>
    </div>
  );
}

export function PolicyRunLog({
  rows,
  running,
}: {
  readonly rows: readonly PolicyLogRow[];
  readonly running: boolean;
}): ReactNode {
  const [closed, setClosed] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [lastRunning, setLastRunning] = useState(running);

  // 运行开始自动展开、结束自动收起；运行中也可以自己收起/再展开（和流程画布一致）
  if (lastRunning !== running) {
    setLastRunning(running);
    setClosed(false);
    setManualOpen(false);
  }
  const open = (running && !closed) || manualOpen;

  return (
    <section data-testid="policy-run-log" className="shrink-0 border-t border-line bg-panel">
      <div className="flex h-6 items-center gap-1.5 px-2">
        <button
          type="button"
          data-testid="policy-run-log-toggle"
          aria-expanded={open}
          title={open ? '收起运行日志' : '展开运行日志'}
          onClick={() => {
            if (open) {
              if (running) {
                setClosed(true);
              }
              setManualOpen(false);
            } else {
              setManualOpen(true);
            }
          }}
          className="flex items-center gap-1 text-badge text-dim hover:text-fg"
        >
          {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
          运行日志
        </button>
        {running ? <span className="text-badge text-faint">运行中</span> : null}
        <span className="flex-1" />
        {rows.length > 0 ? <span className="text-[10px] text-faint">{rows.length} 条</span> : null}
      </div>
      {open ? (
        <div
          role="log"
          aria-live="polite"
          data-testid="policy-run-log-body"
          className="h-40 min-h-0 overflow-auto border-t border-line px-2 py-1 font-mono text-[10px] leading-4"
        >
          {rows.length === 0 ? <div className="text-faint">暂无日志</div> : null}
          {rows.map((row) => (
            <PolicyLogLine key={row.key} row={row} />
          ))}
        </div>
      ) : null}
    </section>
  );
}
