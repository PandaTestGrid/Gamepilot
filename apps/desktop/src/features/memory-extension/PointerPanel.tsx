import { useRef, useState } from 'react';
import { errorText, memoryCall } from './api';
import { PointerResults } from './PointerResults';
import {
  ALL_TYPES,
  type JobSnapshot,
  type MemoryType,
  type PointerChain,
  type Target,
} from './types';

interface PointerSummary {
  scannedBytes?: number;
  truncated?: boolean;
  cancelled?: boolean;
  count?: number;
}

export function PointerPanel({
  onAdd,
}: {
  onAdd: (target: Target, type: MemoryType, value: string) => void;
}) {
  const [address, setAddress] = useState('');
  const [maxDepth, setMaxDepth] = useState('3');
  const [maxOffset, setMaxOffset] = useState('0x1000');
  const [maxScanMb, setMaxScanMb] = useState('0');
  const [type, setType] = useState<MemoryType>('int32');
  const [results, setResults] = useState<PointerChain[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [progress, setProgress] = useState<{ processed: number; total: number } | null>(null);
  const [error, setError] = useState('');
  const activeJob = useRef<string | null>(null);

  async function scan(): Promise<void> {
    setBusy(true);
    setError('');
    setProgress(null);
    setResults([]);
    setTruncated(false);
    setCancelRequested(false);
    try {
      const started = await memoryCall<{ jobId: string }>('pointer.scan', {
        address: address.trim(),
        maxDepth: Number(maxDepth),
        maxOffset,
        maxScanMb: Number(maxScanMb) || 0,
        async: true,
      });
      activeJob.current = started.jobId;
      let cursor = 0;
      try {
        for (;;) {
          await new Promise((resolve) => window.setTimeout(resolve, 120));
          const snapshot = await memoryCall<JobSnapshot<PointerChain>>('job.status', {
            jobId: started.jobId,
            cursor,
          });
          if (snapshot.results?.length) {
            setResults((previous) => [...previous, ...(snapshot.results ?? [])]);
          }
          cursor = snapshot.nextCursor ?? cursor;
          if (snapshot.progress) setProgress(snapshot.progress);
          if (snapshot.state === 'error') throw new Error(snapshot.error ?? '指针扫描失败');
          if (snapshot.state === 'done') {
            const summary = (snapshot.result ?? {}) as PointerSummary;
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
          <span className="text-faint">目标地址</span>
          <input
            className="gp-input w-44 font-mono"
            value={address}
            disabled={busy}
            onChange={(event) => setAddress(event.target.value)}
            placeholder="0x..."
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-faint">最大层数</span>
          <select
            className="gp-select w-20"
            value={maxDepth}
            disabled={busy}
            onChange={(event) => setMaxDepth(event.target.value)}
          >
            {[1, 2, 3, 4, 5].map((value) => (
              <option key={value} value={String(value)}>
                {value}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-faint">最大偏移</span>
          <input
            className="gp-input w-28 font-mono"
            value={maxOffset}
            disabled={busy}
            onChange={(event) => setMaxOffset(event.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-faint">扫描上限 MB</span>
          <input
            className="gp-input w-24"
            type="number"
            min={0}
            value={maxScanMb}
            disabled={busy}
            title="0 表示不限制"
            onChange={(event) => setMaxScanMb(event.target.value)}
          />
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
          disabled={busy || !address.trim()}
          onClick={() => void scan()}
        >
          指针扫描
        </button>
        <button type="button" className="gp-ghost" disabled={!busy || cancelRequested} onClick={() => void cancelScan()}>
          取消扫描
        </button>
        <span className="ml-auto text-faint">
          {busy
            ? `扫描中${percent !== null ? ` ${percent}%` : ''} · ${results.length}`
            : results.length
              ? `链 ${results.length}${truncated ? '（已截断）' : ''}`
              : ''}
        </span>
      </div>
      {error ? <div className="shrink-0 border-b border-line px-3 py-1.5 text-badge text-failed">{error}</div> : null}
      <PointerResults results={results} type={type} onAdd={onAdd} />
    </div>
  );
}
