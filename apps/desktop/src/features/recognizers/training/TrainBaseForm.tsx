/**
 * 「基座 / 增量训练」卡（Step 2 的一部分）：
 *   - 从零/预训练基座：yolo11n / yolo11s；
 *   - 基于已有模型继续训练（增量）：列出 yoloModels 里的 detect 模型，选中 → baseModel=<name>。
 *
 * 纯展示/受控：状态在 TrainDialog。
 */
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

const inputClass =
  'h-7 min-w-0 flex-1 rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg focus:border-brand focus:outline-none';

export function TrainBaseForm({
  mode,
  base,
  selectedModel,
  models,
  busy,
  onChangeMode,
  onChangeBase,
  onChangeModel,
}: {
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
    <section data-testid="train-base-form" className="flex flex-col gap-2 text-badge">
      <h3 className="text-body font-medium text-fg">② 基座 / 训练方式</h3>

      <label className="flex items-start gap-1.5">
        <input
          type="radio"
          name="train-base-mode"
          data-testid="train-base-mode-scratch"
          className="mt-0.5 size-3 shrink-0 accent-[var(--brand)]"
          checked={mode === 'scratch'}
          disabled={busy}
          onChange={() => onChangeMode('scratch')}
        />
        <span className="min-w-0 flex-1">
          <span className="text-fg">预训练基座训练</span>
          <select
            data-testid="train-base"
            aria-label="预训练基座"
            value={base}
            disabled={busy || mode !== 'scratch'}
            onChange={(event) => onChangeBase(event.target.value === 'yolo11s' ? 'yolo11s' : 'yolo11n')}
            className={`${inputClass} ml-1 inline-flex w-auto`}
          >
            {PRESETS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </span>
      </label>

      <label className="flex items-start gap-1.5">
        <input
          type="radio"
          name="train-base-mode"
          data-testid="train-base-mode-incremental"
          className="mt-0.5 size-3 shrink-0 accent-[var(--brand)]"
          checked={mode === 'incremental'}
          disabled={busy || models.length === 0}
          onChange={() => onChangeMode('incremental')}
        />
        <span className="min-w-0 flex-1">
          <span className={models.length === 0 ? 'text-faint' : 'text-fg'}>基于已有模型继续训练（增量）</span>
          {models.length === 0 ? (
            <span className="text-faint"> · 还没有可继续训练的训练模型</span>
          ) : mode === 'incremental' ? (
            <ul data-testid="train-base-models" className="mt-1 flex flex-col gap-1">
              {models.map((model, index) => {
                const metrics = model.detail?.metrics;
                return (
                  <li key={model.name}>
                    <label className="flex items-start gap-1.5 text-dim">
                      <input
                        type="radio"
                        name="train-base-model"
                        data-testid={`train-base-model-${index}`}
                        className="mt-0.5 size-3 shrink-0 accent-[var(--brand)]"
                        checked={selectedModel === model.name}
                        disabled={busy}
                        onChange={() => onChangeModel(model.name)}
                      />
                      <span className="min-w-0">
                        <span className="text-fg">{model.name}</span>
                        <span className="text-faint">
                          {' '}
                          · {model.detail?.classes?.length ?? 0} 类别
                          {metrics?.mAP50 !== undefined ? ` · mAP50 ${metrics.mAP50.toFixed(3)}` : ''}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </span>
      </label>

      <p className="text-[10px] leading-snug text-faint">
        {mode === 'incremental'
          ? '在旧模型权重上继续训，保留已学到的特征；新增类别需要把新类别一起勾上。'
          : '从零训练：不继承旧模型；类别只取「① 训练范围」里勾选的。'}
      </p>
    </section>
  );
}
