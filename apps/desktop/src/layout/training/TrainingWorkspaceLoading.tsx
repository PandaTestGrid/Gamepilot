import { ArrowLeft, Check } from 'lucide-react';
import type { TrainingDatasetProgress } from '@/lib/rpc/training-datasets';
import { AppMark } from '@/layout/shell/AppMark';
import './training-workspace-loading.css';

export type TrainingLoadPhase = 'listing' | 'dataset';

type StepState = 'done' | 'active' | 'waiting';
interface Step { readonly label: string; readonly state: StepState }

function stepsOf(phase: TrainingLoadPhase, progress?: TrainingDatasetProgress | null): Step[] {
  if (phase === 'listing') {
    return [
      { label: '读取数据集列表', state: 'active' },
      { label: '读取素材', state: 'waiting' },
      { label: '准备编辑器', state: 'waiting' },
    ];
  }
  const listed = progress?.phase !== undefined;
  const assetsDone = progress?.phase === 'recordings' || progress?.phase === 'complete';
  const readable = progress?.phase === 'assets' && progress.total > 0;
  return [
    { label: '读取清单', state: listed ? 'done' : 'active' },
    { label: '读取素材', state: assetsDone ? 'done' : readable ? 'active' : 'waiting' },
    { label: progress?.phase === 'recordings' ? '恢复录像' : '准备编辑器', state: progress?.phase === 'complete' ? 'done' : assetsDone ? 'active' : 'waiting' },
  ];
}

/** Real counters only: the bar exists while the engine reports an asset total. */
export function TrainingWorkspaceLoading({ phase, datasetName, progress, onBack }: {
  phase: TrainingLoadPhase;
  datasetName?: string;
  progress?: TrainingDatasetProgress | null;
  onBack?: () => void;
}) {
  const measurable = progress?.phase === 'assets' && progress.total > 0;
  const percent = measurable ? Math.floor(progress.completed / progress.total * 100) : 0;
  const steps = stepsOf(phase, progress);
  const headline = phase === 'listing' ? '正在读取数据集' : '正在打开数据集';
  return <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-panel" aria-busy="true">
    <header className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3">
      <span className="text-body font-medium text-fg">模型训练</span>
      {datasetName ? <span className="min-w-0 truncate text-badge text-dim" title={datasetName}>/ {datasetName}</span> : null}
      <span className="ml-auto" />
      {onBack ? <button type="button" aria-label="返回工作流" title="返回工作流" onClick={onBack}
        className="flex size-6 shrink-0 items-center justify-center text-dim hover:bg-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-brand">
        <ArrowLeft className="size-4" />
      </button> : null}
    </header>

    <div className="training-loading-stage">
      <div className="training-loading-content">
        <div className="training-loading-identity"><AppMark size={48} monochrome /></div>
        <p role="status" aria-live="polite" aria-atomic="true" className="training-loading-title">{headline}</p>
        {datasetName ? <p className="training-loading-name" title={datasetName}>{datasetName}</p> : null}

        <div className="training-loading-track">
          {measurable ? <>
            <div className="mb-3 flex items-baseline justify-between gap-4">
              <span className="tabular-nums text-badge text-dim">第 {progress.completed} 张，共 {progress.total} 张</span>
              <span className="font-mono text-body tabular-nums text-fg">{percent}%</span>
            </div>
            <progress className="training-workspace-progress" aria-label="素材读取进度" value={progress.completed} max={progress.total} />
          </> : <div aria-hidden="true" className="h-0.5 w-full overflow-hidden bg-active"><div className="training-workspace-pending h-full bg-brand" /></div>}
        </div>

        <ol className="training-loading-steps" aria-label="加载阶段">
          {steps.map((step, index) => <li key={index} data-state={step.state} aria-current={step.state === 'active' ? 'step' : undefined}>
            <span className="training-loading-step-icon" aria-hidden="true">
              {step.state === 'done' ? <Check size={12} /> : <span className={step.state === 'active' ? 'training-step-dot' : ''} />}
            </span>
            <span>{step.label}</span>
          </li>)}
        </ol>
      </div>
    </div>
  </div>;
}
