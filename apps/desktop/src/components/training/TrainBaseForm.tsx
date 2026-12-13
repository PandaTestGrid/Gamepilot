import type { ReactNode } from 'react';
import type { YoloModelDetail } from '@/lib/rpc';

export type TrainBaseMode = 'scratch' | 'incremental';
export type TrainBasePreset = 'yolo11n' | 'yolo11s';
export interface TrainBaseModelOption {
  readonly name: string;
  readonly detail: YoloModelDetail | null;
}

const PRESETS: ReadonlyArray<{ value: TrainBasePreset; label: string }> = [
  { value: 'yolo11n', label: 'yolo11n（推荐）' },
  { value: 'yolo11s', label: 'yolo11s（GPU 更快）' },
];
const inputClass = 'h-8 w-full min-w-0 rounded-sm border border-line bg-canvas px-2 text-body text-fg focus:border-brand focus:outline-none disabled:opacity-40';
const radioClass = 'size-3 shrink-0 accent-[var(--brand)]';

/** Controlled base selection; labels contain only their own radio, never another control. */
export function TrainBaseForm({ mode, base, selectedModel, models, busy, onChangeMode, onChangeBase, onChangeModel }: {
  readonly mode: TrainBaseMode;
  readonly base: TrainBasePreset;
  readonly selectedModel: string;
  readonly models: readonly TrainBaseModelOption[];
  readonly busy: boolean;
  readonly onChangeMode: (mode: TrainBaseMode) => void;
  readonly onChangeBase: (base: TrainBasePreset) => void;
  readonly onChangeModel: (name: string) => void;
}): ReactNode {
  return (
    <section data-testid="train-base-form" className="flex min-w-0 flex-col gap-3 text-badge">
      <h3 className="text-body font-medium text-fg">② 基座 / 训练方式</h3>
      <div className="flex min-w-0 flex-col gap-1.5">
        <label className="flex min-h-6 items-center gap-2 text-fg">
          <input type="radio" name="train-base-mode" data-testid="train-base-mode-scratch"
            className={radioClass} checked={mode === 'scratch'} disabled={busy} onChange={() => onChangeMode('scratch')} />
          <span>预训练基座训练</span>
        </label>
        <select data-testid="train-base" aria-label="预训练基座" value={base} disabled={busy || mode !== 'scratch'}
          onChange={(event) => onChangeBase(event.target.value === 'yolo11s' ? 'yolo11s' : 'yolo11n')} className={inputClass}>
          {PRESETS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </div>
      <div className="flex min-w-0 flex-col gap-1.5">
        <label className={`flex min-h-6 items-center gap-2 ${models.length === 0 ? 'text-faint' : 'text-fg'}`}>
          <input type="radio" name="train-base-mode" data-testid="train-base-mode-incremental"
            className={radioClass} checked={mode === 'incremental'} disabled={busy || models.length === 0}
            onChange={() => {
              if (!selectedModel && models[0]) onChangeModel(models[0].name);
              onChangeMode('incremental');
            }} />
          <span>基于已有模型继续训练（增量）</span>
        </label>
        {mode === 'incremental' && models.length > 0 ? (
          <ul data-testid="train-base-models" className="flex min-w-0 flex-col gap-1">
            {models.map((model, index) => {
              const metrics = model.detail?.metrics;
              return <li key={model.name}>
                <label className="flex min-h-8 items-center gap-2 text-dim">
                  <input type="radio" name="train-base-model" data-testid={`train-base-model-${index}`}
                    className={radioClass} checked={selectedModel === model.name} disabled={busy} onChange={() => onChangeModel(model.name)} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body text-fg" title={model.name}>{model.name}</span>
                    <span className="block text-faint">{model.detail?.classes?.length ?? 0} 类别
                      {metrics?.mAP50 !== undefined ? ` · mAP50 ${metrics.mAP50.toFixed(3)}` : ''}</span>
                  </span>
                </label>
              </li>;
            })}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
