import { Check } from 'lucide-react';
import type { DatasetPreviewProgress } from '@/lib/rpc';
import './dataset-loading.css';

type StepState = 'done' | 'active' | 'waiting';
interface Step { readonly label: string; readonly state: StepState; readonly detail?: string }

function stepsOf(progress?: DatasetPreviewProgress | null): Step[] {
  const scanning = progress?.phase === 'scan';
  const hashing = progress?.phase === 'hash';
  const done = progress?.phase === 'complete';
  const hashDetail = hashing || done ? `${progress?.completed ?? 0} / ${progress?.total ?? 0}` : undefined;
  return [
    { label: '读取标注文件', state: scanning || !progress ? 'active' : 'done' },
    { label: '读取标注图片', state: done ? 'done' : hashing ? 'active' : scanning ? 'waiting' : 'active', ...(hashDetail ? { detail: hashDetail } : {}) },
    { label: '准备样本', state: done ? 'done' : 'waiting' },
  ];
}

/** Real counters from the engine: no bar until it reports a picture total. */
export function DatasetLoading({ progress }: { progress?: DatasetPreviewProgress | null }) {
  const hashing = progress?.phase === 'hash' && progress.total > 0;
  const percent = hashing ? Math.floor(progress.completed / progress.total * 100) : 0;
  return <div className="flex min-h-0 flex-1 items-center overflow-auto px-2 py-6" aria-busy="true">
    <div className="w-full max-w-xl">
      <p role="status" aria-live="polite" aria-atomic="true" className="text-body text-fg">正在读取数据集</p>
      <ol className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-badge" aria-label="加载阶段">
        {stepsOf(progress).map((step, index) => <li key={step.label} className="flex items-center gap-2">
          {index > 0 ? <span aria-hidden="true" className="text-faint">›</span> : null}
          <span className="flex items-center gap-1.5">
            {step.state === 'done' ? <Check aria-hidden="true" className="size-3 text-state-confirmed" /> : null}
            {step.state === 'active' ? <span aria-hidden="true" className="dataset-step-dot size-1.5 rounded-full bg-brand" /> : null}
            <span className={step.state === 'active' ? 'text-fg' : step.state === 'done' ? 'text-dim' : 'text-faint'}>{step.label}</span>
          </span>
          {step.detail ? <span className="tabular-nums text-dim">{step.detail}</span> : null}
        </li>)}
      </ol>
      {hashing ? <div className="mt-4">
        <progress className="dataset-loading-progress" aria-label="标注图片读取进度" value={progress.completed} max={progress.total} />
        <div className="mt-2 flex items-baseline justify-between gap-4">
          <span className="tabular-nums text-badge text-dim">第 {progress.completed} 张，共 {progress.total} 张</span>
          <span className="tabular-nums text-badge text-fg">{percent}%</span>
        </div>
      </div> : <div aria-hidden="true" className="mt-4 h-1 w-full overflow-hidden rounded-sm bg-active"><div className="dataset-loading-pending h-full rounded-sm bg-brand" /></div>}
    </div>
  </div>;
}
