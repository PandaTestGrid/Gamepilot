/** 训练 Tab（Training Center）：左参数/范围，右进度 + 曲线 + 日志 + 结果。 */
import type { ReactNode } from 'react';

import { TrainBaseForm } from '@/features/recognizers/training/TrainBaseForm';
import { TrainParamsForm } from '@/features/recognizers/training/TrainParamsForm';
import { TrainProgressPanel } from '@/features/recognizers/training/TrainProgress';
import { TrainResultPanel } from '@/features/recognizers/training/TrainResultPanel';
import { TrainingChart } from '@/features/recognizers/training/TrainingChart';
import type { useTrainSession } from '@/features/recognizers/training/use-train-session';
import type { DatasetPreview } from '@/lib/rpc';

import type { WorkspaceData } from '../use-workspace-data';
import { TrainLogPanel } from '../TrainLogPanel';

type Session = ReturnType<typeof useTrainSession>;

export function TrainingTab({
  preview,
  data,
  session,
  logs,
  onChangeScope,
  onModelsChanged,
}: {
  readonly preview: DatasetPreview | null;
  readonly data: WorkspaceData;
  readonly session: Session;
  readonly logs: readonly string[];
  readonly onChangeScope: () => void;
  readonly onModelsChanged: () => void;
}): ReactNode {
  const { jobId, jobName, snapshot, phase, busy, saving, saveError, switchedTo } = session;

  return (
    <div
      data-testid="ws-training"
      className="grid h-full min-h-0 grid-cols-1 gap-4 overflow-y-auto lg:grid-cols-[340px_minmax(0,1fr)] lg:overflow-hidden"
    >
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto border-line pr-0 lg:pr-2">
        <section className="flex flex-col gap-1.5 rounded-sm border border-line bg-panel px-2.5 py-2 text-badge">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-fg">训练范围</span>
            <button
              type="button"
              data-testid="ws-modify-scope"
              onClick={onChangeScope}
              className="h-6 rounded-sm border border-line px-2 text-[10px] text-dim hover:bg-raised hover:text-fg"
            >
              修改范围
            </button>
          </div>
          <p data-testid="ws-train-scope-chips" className="text-dim">
            {data.selectedSources.length} 工作流 · {data.selectedClasses.length} 类别 ·{' '}
            {data.scopeImages} 图 · {data.scopeBoxes} 框
          </p>
        </section>

        {preview ? (
          <TrainBaseForm
            mode={data.baseMode}
            base={data.base}
            selectedModel={data.incrementalModel}
            models={data.detectRows}
            busy={busy}
            onChangeMode={data.setBaseMode}
            onChangeBase={data.setBase}
            onChangeModel={data.setIncrementalModel}
          />
        ) : null}

        <TrainParamsForm
          epochs={data.epochs}
          imgsz={data.imgsz}
          device={data.device}
          name={data.name}
          busy={busy}
          canTrain={data.canTrain}
          blockersCount={preview?.blockers.length ?? 0}
          starting={session.starting}
          startError={session.startError}
          onEpochsChange={data.setEpochs}
          onImgszChange={data.setImgsz}
          onDeviceChange={data.setDevice}
          onNameChange={data.setName}
          onStart={() => void session.beginTrain()}
        />
      </div>

      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
        {jobId ? (
          <>
            <div className="flex items-center justify-between gap-2">
              <span className="text-body font-medium text-fg">训练进度</span>
              {busy ? null : (
                <button
                  type="button"
                  data-testid="ws-train-reset"
                  onClick={session.backToSettings}
                  className="h-6 rounded-sm border border-line px-2 text-badge text-dim hover:bg-raised hover:text-fg"
                >
                  返回设置
                </button>
              )}
            </div>
            <TrainProgressPanel
              phase={phase}
              snapshot={snapshot}
              busy={busy}
              cancelling={session.cancelling}
              onCancel={() => void session.cancelTrain()}
            />
            <TrainingChart history={snapshot?.history ?? []} />
            <TrainLogPanel lines={logs} />
            <TrainResultPanel
              done={phase === 'done'}
              failed={phase === 'failed'}
              cancelled={phase === 'cancelled'}
              modelName={snapshot?.model ?? jobName}
              parent={snapshot?.parent}
              error={snapshot?.error}
              starting={session.starting}
              canTrain={data.canTrain}
              saving={saving}
              saveError={saveError}
              switchedTo={switchedTo}
              onSave={() => void session.saveAndSwitch().then(onModelsChanged)}
              onRetry={() => void session.beginTrain()}
            />
          </>
        ) : (
          <div className="flex flex-col gap-3">
            <p className="text-badge text-faint">选择参数后开始训练；进度、曲线与日志会显示在这里。</p>
            <TrainLogPanel lines={[]} />
          </div>
        )}
      </div>
    </div>
  );
}
