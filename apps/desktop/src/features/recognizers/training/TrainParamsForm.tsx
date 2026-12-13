/**
 * 训练参数表单（纯展示/受控）：epochs / imgsz / device / 模型名 + 开始按钮。
 *
 * 基座/增量选择在 `TrainBaseForm`；状态仍由 TrainDialog 持有。
 */
import { Loader2, Play } from 'lucide-react';
import type { ReactNode } from 'react';

import type { TrainStartOptions } from '@/lib/rpc';

type TrainDevice = NonNullable<TrainStartOptions['device']>;

const IMGSZ_OPTIONS = [480, 640, 960, 1280] as const;
const DEVICE_OPTIONS: ReadonlyArray<{ value: TrainDevice; label: string }> = [
  { value: 'auto', label: '自动' },
  { value: 'cpu', label: 'CPU' },
  { value: 'cuda', label: 'CUDA' },
];

const inputClass =
  'h-7 min-w-0 flex-1 rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg focus:border-brand focus:outline-none';

export function TrainParamsForm({
  epochs,
  imgsz,
  device,
  name,
  busy,
  canTrain,
  blockersCount,
  starting,
  startError,
  onEpochsChange,
  onImgszChange,
  onDeviceChange,
  onNameChange,
  onStart,
}: {
  readonly epochs: number;
  readonly imgsz: number;
  readonly device: TrainDevice;
  readonly name: string;
  readonly busy: boolean;
  readonly canTrain: boolean;
  readonly blockersCount: number;
  readonly starting: boolean;
  readonly startError: string | null;
  readonly onEpochsChange: (value: number) => void;
  readonly onImgszChange: (value: number) => void;
  readonly onDeviceChange: (value: TrainDevice) => void;
  readonly onNameChange: (value: string) => void;
  readonly onStart: () => void;
}): ReactNode {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-body font-medium text-fg">训练参数</h3>
      <label className="flex items-center justify-between gap-2 text-badge text-faint">
        <span className="shrink-0">Epochs</span>
        <input
          data-testid="train-epochs"
          aria-label="Epochs"
          type="number"
          min={1}
          max={1000}
          value={epochs}
          disabled={busy}
          onChange={(event) =>
            onEpochsChange(Math.min(1000, Math.max(1, Math.round(Number(event.target.value) || 1))))
          }
          className={inputClass}
        />
      </label>
      <label className="flex items-center justify-between gap-2 text-badge text-faint">
        <span className="shrink-0">图像尺寸</span>
        <select
          data-testid="train-imgsz"
          aria-label="图像尺寸"
          value={imgsz}
          disabled={busy}
          onChange={(event) => onImgszChange(Number(event.target.value))}
          className={inputClass}
        >
          {IMGSZ_OPTIONS.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center justify-between gap-2 text-badge text-faint">
        <span className="shrink-0">训练设备</span>
        <select
          data-testid="train-device"
          aria-label="训练设备"
          value={device}
          disabled={busy}
          onChange={(event) => {
            const value = event.target.value;
            onDeviceChange(value === 'cpu' || value === 'cuda' ? value : 'auto');
          }}
          className={inputClass}
        >
          {DEVICE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-badge text-faint">
        <span>模型名（留空 = 自动命名）</span>
        <input
          data-testid="train-name"
          aria-label="模型名"
          value={name}
          disabled={busy}
          placeholder="例如：斗技按钮-v1"
          onChange={(event) => onNameChange(event.target.value)}
          className={inputClass}
        />
      </label>
      {startError ? <p className="text-badge text-failed">{startError}</p> : null}
      {canTrain && blockersCount > 0 ? (
        <p className="text-[10px] leading-snug text-pending">
          样本较少：可以训练，但指标仅供参考（每类 ≥20 张效果更稳）。
        </p>
      ) : null}
      <button
        type="button"
        data-testid="train-start"
        disabled={!canTrain || starting || busy}
        onClick={onStart}
        title={
          canTrain
            ? '用勾选的数据开始训练（样本少时指标仅供参考）'
            : '先勾选至少一个工作流和类别（且至少 2 张图）'
        }
        className="flex h-8 w-full items-center justify-center gap-1.5 rounded-sm border border-brand/50 text-body text-brand hover:bg-brand/10 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {starting || busy ? (
          <Loader2 className="size-3.5 animate-spin" />
        ) : (
          <Play className="size-3.5" strokeWidth={1.75} />
        )}
        {busy ? '训练中…' : starting ? '启动中…' : '开始训练'}
      </button>
      <p className="text-[10px] leading-snug text-faint">
        训练在引擎侧后台跑；完成后「保存并切换」把权重设为当前模型。训练期间不要关闭引擎。
      </p>
    </section>
  );
}
