/**
 * 训练模型弹窗（v3.2 产品化）：范围摘要 chips → 紧凑选择 + 样本框预览 → 训练/进度主视图。
 *
 * 打开 → `datasetPreview()` 体检 + `yoloModels()`（增量候选）
 * → 勾选来源/类别（只有勾选的参与训练）→ 基座/参数 → `trainStart`
 * → 进度 + 实时曲线（useTrainJob）→ 完成后 `yolo.model.set` 保存并切换。
 */
import { Cpu, Loader2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import { yoloModels, type TrainStartOptions } from '@/lib/rpc';

import { DatasetIssues } from './DatasetIssues';
import { DatasetSamples } from './DatasetSamples';
import {
  TrainBaseForm,
  type TrainBaseMode,
  type TrainBaseModelOption,
  type TrainBasePreset,
} from './TrainBaseForm';
import { TrainParamsForm } from './TrainParamsForm';
import { TrainRunningPane } from './TrainRunningPane';
import { TrainScopeForm } from './TrainScopeForm';
import { useDatasetPreview } from './use-dataset-preview';
import { useTrainSession } from './use-train-session';

const MODAL_SIZE = 'flex h-[min(92vh,900px)] w-[min(1180px,96vw)] flex-col overflow-hidden';

type TrainDevice = NonNullable<TrainStartOptions['device']>;

export function TrainDialog({ open, onClose }: { open: boolean; onClose: () => void }): ReactNode {
  const [selectedSources, setSelectedSources] = useState<string[]>([]);
  const [selectedClasses, setSelectedClasses] = useState<string[]>([]);

  // 数据体检 + 默认全选（来源/类别都先全勾上，用户再取消调试数据）
  const { preview, loading, previewError, reload } = useDatasetPreview(open, (result) => {
    setSelectedSources((result.sources ?? []).map((source) => source.workflow));
    setSelectedClasses(result.classes.map((item) => item.label));
  });

  const [baseMode, setBaseMode] = useState<TrainBaseMode>('scratch');
  const [base, setBase] = useState<TrainBasePreset>('yolo11n');
  const [incrementalModel, setIncrementalModel] = useState('');
  const [models, setModels] = useState<TrainBaseModelOption[]>([]);

  const [epochs, setEpochs] = useState(30);
  const [valRatio, setValRatio] = useState(0.2);
  const [imgsz, setImgsz] = useState(640);
  const [device, setDevice] = useState<TrainDevice>('auto');
  const [name, setName] = useState('');


  // 增量训练候选：yoloModels 里已登记的固定类别（fixed）模型
  useEffect(() => {
    if (!open) {
      return;
    }
    let disposed = false;
    void yoloModels()
      .then((result) => {
        if (disposed) {
          return;
        }
        const details = result.details ?? {};
        setModels(
          result.models
            .filter((modelName) => details[modelName]?.modelType === 'fixed')
            .map((modelName) => ({ name: modelName, detail: details[modelName] ?? null })),
        );
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, [open]);

  // 范围摘要（全弹窗唯一统计）与「开始训练」用同一份选择
  const scopeImages = (preview?.sources ?? [])
    .filter((source) => selectedSources.includes(source.workflow))
    .reduce((sum, source) => sum + source.examples, 0);
  const scopeBoxes = (preview?.classes ?? [])
    .filter((item) => selectedClasses.includes(item.label))
    .reduce((sum, item) => sum + item.boxes, 0);
  const canTrain =
    selectedSources.length > 0 &&
    selectedClasses.length > 0 &&
    scopeImages >= 2 &&
    (baseMode === 'scratch' || incrementalModel.length > 0);

  const {
    jobId,
    jobName,
    snapshot,
    phase,
    busy,
    starting,
    startError,
    cancelling,
    saving,
    saveError,
    switchedTo,
    beginTrain,
    cancelTrain,
    saveAndSwitch,
    backToSettings,
  } = useTrainSession({
    active: open,
    canStart: () => canTrain,
    buildOptions: () => ({
      epochs,
      valRatio,
      imgsz,
      device,
      classes: [...selectedClasses],
      sources: [...selectedSources],
      baseModel: baseMode === 'incremental' ? incrementalModel : base,
      ...(baseMode === 'scratch' ? { base } : {}),
      ...(name.trim() ? { name: name.trim() } : {}),
    }),
  });

  if (!open) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4" onMouseDown={onClose}>
      <div
        data-testid="train-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="训练模型"
        className={`${MODAL_SIZE} rounded-md border border-line bg-panel text-body`}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-3">
          <Cpu className="size-3.5 shrink-0 text-brand" strokeWidth={1.75} />
          <span className="shrink-0 font-medium text-fg">训练模型</span>
          <span
            data-testid="train-scope-chips"
            className="min-w-0 flex-1 truncate text-badge text-faint"
            title={preview?.root ?? ''}
          >
            {selectedSources.length} 工作流 · {selectedClasses.length} 类别 · {scopeImages} 图 ·{' '}
            {scopeBoxes} 框
          </span>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="flex size-6 shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
          >
            <X className="size-3.5" />
          </button>
        </header>

        {jobId ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
            <TrainRunningPane
              jobName={jobName}
              snapshot={snapshot}
              phase={phase}
              busy={busy}
              cancelling={cancelling}
              starting={starting}
              canTrain={canTrain}
              saving={saving}
              saveError={saveError}
              switchedTo={switchedTo}
              onCancel={() => void cancelTrain()}
              onRetry={() => void beginTrain()}
              onSave={() => void saveAndSwitch()}
              onBack={backToSettings}
            />
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-[minmax(0,1fr)_340px] lg:overflow-hidden">
            <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-4 py-3">
              {loading ? (
                <p className="flex items-center gap-2 text-badge text-dim">
                  <Loader2 className="size-3.5 animate-spin" />
                  正在检查训练数据…
                </p>
              ) : previewError ? (
                <div className="flex flex-col items-start gap-2 text-badge text-failed">
                  <span>检查训练数据失败：{previewError}</span>
                  <button
                    type="button"
                    onClick={() => void reload()}
                    className="h-7 rounded-sm border border-line px-2 text-dim hover:bg-raised hover:text-fg"
                  >
                    重试
                  </button>
                </div>
              ) : preview ? (
                <>
                  <TrainScopeForm
                    preview={preview}
                    selectedSources={selectedSources}
                    selectedClasses={selectedClasses}
                    busy={busy}
                    onToggleSource={(workflow) =>
                      setSelectedSources((current) =>
                        current.includes(workflow)
                          ? current.filter((item) => item !== workflow)
                          : [...current, workflow],
                      )
                    }
                    onAllSources={(all) =>
                      setSelectedSources(all ? (preview.sources ?? []).map((source) => source.workflow) : [])
                    }
                    onToggleClass={(label) =>
                      setSelectedClasses((current) =>
                        current.includes(label)
                          ? current.filter((item) => item !== label)
                          : [...current, label],
                      )
                    }
                    onAllClasses={(all) =>
                      setSelectedClasses(all ? preview.classes.map((item) => item.label) : [])
                    }
                  />
                  <DatasetSamples samples={preview.samples ?? []} />
                  <DatasetIssues blockers={preview.blockers} warnings={preview.warnings} />
                </>
              ) : null}
            </div>

            <aside className="flex min-h-0 flex-col gap-4 overflow-y-auto border-t border-line px-3 py-3 lg:border-t-0 lg:border-l">
              {preview ? (
                <TrainBaseForm
                  mode={baseMode}
                  base={base}
                  selectedModel={incrementalModel}
                  models={models}
                  busy={busy}
                  onChangeMode={(next) => {
                    setBaseMode(next);
                    if (next === 'incremental' && !incrementalModel && models[0]) {
                      setIncrementalModel(models[0].name);
                    }
                  }}
                  onChangeBase={setBase}
                  onChangeModel={setIncrementalModel}
                />
              ) : null}
              <TrainParamsForm
                epochs={epochs}
                valRatio={valRatio}
                onValRatioChange={setValRatio}
                imgsz={imgsz}
                device={device}
                name={name}
                busy={busy}
                canTrain={canTrain}
                blockersCount={preview?.blockers.length ?? 0}
                starting={starting}
                startError={startError}
                onEpochsChange={setEpochs}
                onImgszChange={setImgsz}
                onDeviceChange={setDevice}
                onNameChange={setName}
                onStart={() => void beginTrain()}
              />
            </aside>
          </div>
        )}
      </div>
    </div>
  );
}
