/**
 * 训练中/完成后的主视图：进度 + 实时曲线 + 结果（不再同时挤数据选择区）。
 */
import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';

import type { TrainStatus } from '@/lib/rpc';

import { TrainProgressPanel } from './TrainProgress';
import { TrainResultPanel } from './TrainResultPanel';
import { TrainingChart } from './TrainingChart';

export function TrainRunningPane({
  jobName,
  snapshot,
  phase,
  busy,
  cancelling,
  starting,
  canTrain,
  saving,
  saveError,
  switchedTo,
  onCancel,
  onRetry,
  onSave,
  onBack,
}: {
  readonly jobName: string;
  readonly snapshot: TrainStatus | null;
  readonly phase: string | null;
  readonly busy: boolean;
  readonly cancelling: boolean;
  readonly starting: boolean;
  readonly canTrain: boolean;
  readonly saving: boolean;
  readonly saveError: string | null;
  readonly switchedTo: string | null;
  readonly onCancel: () => void;
  readonly onRetry: () => void;
  readonly onSave: () => void;
  readonly onBack: () => void;
}): ReactNode {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-body font-medium text-fg">训练进度</span>
        {busy ? null : (
          <button
            type="button"
            data-testid="train-back"
            onClick={onBack}
            className="flex h-6 items-center gap-1 rounded-sm border border-line px-2 text-badge text-dim hover:bg-raised hover:text-fg"
          >
            <ArrowLeft className="size-3" strokeWidth={1.75} />
            返回训练设置
          </button>
        )}
      </div>

      <TrainProgressPanel
        phase={phase}
        snapshot={snapshot}
        busy={busy}
        cancelling={cancelling}
        onCancel={onCancel}
      />
      <TrainingChart history={snapshot?.history ?? []} />
      <TrainResultPanel
        done={phase === 'done'}
        failed={phase === 'failed'}
        cancelled={phase === 'cancelled'}
        modelName={snapshot?.model ?? jobName}
        parent={snapshot?.parent}
        error={snapshot?.error}
        starting={starting}
        canTrain={canTrain}
        saving={saving}
        saveError={saveError}
        switchedTo={switchedTo}
        onSave={onSave}
        onRetry={onRetry}
      />
    </div>
  );
}
