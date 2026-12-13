import { useState, type ReactNode } from 'react';

export function RecordingDeduplicateControl({
  disabled,
  busy,
  onRun,
}: {
  readonly disabled: boolean;
  readonly busy: boolean;
  readonly onRun: (threshold: number) => void;
}): ReactNode {
  const [threshold, setThreshold] = useState(0.98);
  return (
    <div className="ml-auto flex shrink-0 items-center gap-1.5">
      <label
        className="flex items-center gap-1 text-badge text-dim"
        title="相似度达到阈值时去重；越接近1越严格"
      >
        <span>阈值</span>
        <input
          aria-label="重复帧相似度阈值"
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={threshold}
          disabled={disabled || busy}
          onChange={(event) => setThreshold(event.target.valueAsNumber)}
          className="h-3 w-16 accent-[var(--brand)] disabled:opacity-35"
        />
        <output className="w-7 tabular-nums">{threshold.toFixed(2)}</output>
      </label>
      <button
        type="button"
        disabled={disabled || busy}
        onClick={() => onRun(threshold)}
        title="清理当前录像中相邻的相似帧，保留首帧"
        className="h-5 rounded-sm border border-line bg-canvas px-1.5 text-badge text-dim hover:border-brand/50 hover:text-fg disabled:opacity-35"
      >
        {busy ? '去重中…' : '去重'}
      </button>
    </div>
  );
}
