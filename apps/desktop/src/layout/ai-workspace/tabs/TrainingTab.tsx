/** Training parameters stay on the right of the dataset; progress remains in the same column. */
import type { ReactNode } from 'react';
import { ClassifierDatasetInfo } from '@/components/training/ClassifierDatasetInfo';
import { ClassifierReportPanel } from '@/components/training/ClassifierReportPanel';
import { TrainBaseForm } from '@/components/training/TrainBaseForm';
import { TrainMethodForm } from '@/components/training/TrainMethodForm';
import { TrainParamsForm } from '@/components/training/TrainParamsForm';
import { TrainProgressPanel } from '@/components/training/TrainProgress';
import { TrainResultPanel } from '@/components/training/TrainResultPanel';
import { TrainingChart } from '@/components/training/TrainingChart';
import { isSwitchable } from '@/components/training/train-target';
import type { useTrainSession } from '@/components/training/use-train-session';
import type { WorkspaceData } from '../use-workspace-data';
import { TrainLogPanel } from '../TrainLogPanel';
import { methodOfTarget } from '../workspace-options';

type Session = ReturnType<typeof useTrainSession>;
export function TrainingTab({ data, session, logs, onModelsChanged }: {
  readonly data: WorkspaceData; readonly session: Session; readonly logs: readonly string[];
  readonly onModelsChanged: () => void;
}): ReactNode {
  const { jobId, jobName, snapshot, phase, busy, saving, saveError, switchedTo } = session;
  const locked = busy || session.starting;
  const classifier = data.target === 'classifier';
  const jobMethod = snapshot?.method ?? methodOfTarget(session.kind);
  return (
    <aside aria-label="训练参数与进度" data-testid="ws-training" className="flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto border-t border-line p-3 lg:border-t-0 lg:border-l">
      <TrainMethodForm value={data.target} busy={locked} partialClasses={data.partialClasses} onChange={data.setTarget} />
      {classifier ? (
        <ClassifierDatasetInfo groups={data.scopeGroups} blockers={data.scopePreview?.blockers ?? []}
          ready={data.scopePreview?.ready !== false} />
      ) : (
        <TrainBaseForm mode={data.baseMode} base={data.base} selectedModel={data.incrementalModel}
          models={data.baseRows} busy={locked} onChangeMode={data.setBaseMode}
          onChangeBase={data.setBase} onChangeModel={data.setIncrementalModel} />
      )}
      <TrainParamsForm epochs={data.epochs} valRatio={data.valRatio} onValRatioChange={data.setValRatio}
        imgsz={data.imgsz} device={data.device} name={data.name} busy={locked} canTrain={data.canTrain}
        blockersCount={data.scopePreview?.blockers.length ?? 0} starting={session.starting} startError={session.startError}
        onEpochsChange={data.setEpochs} onImgszChange={data.setImgsz} onDeviceChange={data.setDevice}
        onNameChange={data.setName} onStart={() => void session.beginTrain()}
        classifier={classifier ? data.classifierForm : undefined} onClassifierChange={data.setClassifierForm} />
      {jobId ? (
        <section aria-label="训练进度" className="flex flex-col gap-3 border-t border-line pt-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-body font-medium text-fg">训练进度</span>
            {!busy ? <button type="button" data-testid="ws-train-reset" onClick={session.backToSettings}
              className="h-6 rounded-sm border border-line px-2 text-badge text-dim hover:bg-raised hover:text-fg">返回设置</button> : null}
          </div>
          <TrainProgressPanel phase={phase} snapshot={snapshot} busy={busy} cancelling={session.cancelling}
            method={jobMethod} onCancel={() => void session.cancelTrain()} />
          <TrainingChart history={snapshot?.history ?? []} method={jobMethod} />
          <TrainLogPanel lines={logs} />
          <TrainResultPanel done={phase === 'done'} failed={phase === 'failed'} cancelled={phase === 'cancelled'}
            modelName={snapshot?.model ?? jobName} parent={snapshot?.parent} error={snapshot?.error}
            starting={session.starting} canTrain={data.canTrain} saving={saving} saveError={saveError} switchedTo={switchedTo}
            canSwitch={isSwitchable(session.kind)}
            onFinish={() => { session.backToSettings(); onModelsChanged(); }}
            onSave={() => void session.saveAndSwitch().then(onModelsChanged)} onRetry={() => void session.beginTrain()} />
          {phase === 'done' && snapshot?.report ? <ClassifierReportPanel report={snapshot.report} /> : null}
        </section>
      ) : null}
    </aside>
  );
}
