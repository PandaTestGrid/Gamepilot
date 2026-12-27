import { useRef, useState } from 'react';
import { errorText, memoryCall } from './api';
import { ScanResults } from './ScanResults';
import {
  ALL_TYPES,
  type JobSnapshot,
  type MemoryType,
  type ModuleInfo,
  type ScanResult,
} from './types';

interface AobSummary {
  count?: number;
  truncated?: boolean;
  cancelled?: boolean;
}

export function AobPanel({
  modules,
  onAdd,
}: {
  modules: ModuleInfo[];
  onAdd: (address: string, type: MemoryType, value: string) => void;
}) {
  const [pattern, setPattern] = useState('');
  const [scope, setScope] = useState('');
  const [type, setType] = useState<MemoryType>('int32');
  const [results, setResults] = useState<ScanResult[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [progress, setProgress] = useState<{ processed: number; total: number } | null>(null);
  const [error, setError] = useState('');
  const activeJob = useRef<string | null>(null);

  async function runStream(): Promise<void> {
    setBusy(true);
    setError('');
    setProgress(null);
    setResults([]);
    setTruncated(false);
    setCancelRequested(false);
    try {
      const started = await memoryCall<{ jobId: string }>('aob.scan', {
        pattern,
        ...(scope ? { module: scope } : {}),
        async: true,
      });
      activeJob.current = started.jobId;
      let cursor = 0;
      try {
        for (;;) {
          await new Promise((resolve) => window.setTimeout(resolve, 120));
          const snapshot = await memoryCall<JobSnapshot>('job.status', {
            jobId: started.jobId,
            cursor,
          });
          if (snapshot.results?.length) {
            setResults((previous) => [...previous, ...(snapshot.results ?? [])]);
          }
          cursor = snapshot.nextCursor ?? cursor;
          if (snapshot.progress) setProgress(snapshot.progress);
          if (snapshot.state === 'error') throw new Error(snapshot.error ?? '扫描失败');
          if (snapshot.state === 'done') {
            const summary = (snapshot.result ?? {}) as AobSummary;
            setTruncated(Boolean(summary.truncated));
            return;
          }
        }
      } finally {
        if (activeJob.current === started.jobId) activeJob.current = null;
      }
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
      setProgress(null);
      setCancelRequested(false);
    }
  }

  async function cancelScan(): Promise<void> {
    const jobId = activeJob.current;
    if (!jobId) return;
    setCancelRequested(true);
    try {
      await memoryCall('job.cancel', { jobId });
    } catch (cause) {
      setError(errorText(cause));
      setCancelRequested(false);
    }
  }

  const percent =
    progress && progress.total > 0
      ? Math.floor(Math.min(1, progress.processed / progress.total) * 100)
      : null;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-end gap-2 border-b border-line px-3 py-2 text-badge">
        <label className="flex flex-col gap-1">
          <span className="text-faint">特征码</span>
          <input
            className="gp-input w-80 font-mono"
            value={pattern}
            onChange={(event) => setPattern(event.target.value)}
            placeholder="48 8B ?? ?? 89"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-faint">范围</span>
          <select
            className="gp-select w-40"
            value={scope}
            disabled={busy}
            onChange={(event) => setScope(event.target.value)}
          >
            <option value="">全部内存</option>
            {modules.map((module) => (
              <option key={`${module.name}:${module.base}`} value={module.name}>
                {module.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-faint">添加类型</span>
          <select
            className="gp-select w-28"
            value={type}
            disabled={busy}
            onChange={(event) => setType(event.target.value as MemoryType)}
          >
            {ALL_TYPES.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="gp-ghost"
          disabled={busy || !pattern.trim()}
          onClick={() => void runStream()}
        >
          特征码扫描
        </button>
        <button type="button" className="gp-ghost" disabled={!busy || cancelRequested} onClick={() => void cancelScan()}>
          取消扫描
        </button>
        <span className="ml-auto text-faint">
          {busy
            ? `扫描中${percent !== null ? ` ${percent}%` : ''} · ${results.length}`
            : results.length
              ? `结果 ${results.length}${truncated ? '（已截断）' : ''}`
              : ''}
        </span>
      </div>
      {error ? <div className="shrink-0 border-b border-line px-3 py-1.5 text-badge text-failed">{error}</div> : null}
      <ScanResults results={results} type={type} onAdd={onAdd} showValues={false} />
    </div>
  );
}
