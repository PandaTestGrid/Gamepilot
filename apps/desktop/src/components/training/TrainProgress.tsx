/**
 * 训练进度面板：状态文案 + 进度条 + epoch + metrics + 取消按钮。
 *
 * 拆出来只为让 `TrainDialog` 保持在 400 行以内（纯展示，不含任何订阅逻辑）。
 */
import type { ReactNode } from 'react';

import type { TrainMethod, TrainStatus } from '@/lib/rpc';

const PHASE_LABEL: Readonly<Record<string, string>> = {
  preparing: '准备训练环境…',
  dataset: '生成数据集…',
  training: '训练中',
  saving: '保存权重…',
  done: '训练完成',
  cancelled: '已取消',
  failed: '训练失败',
};

export function TrainProgressPanel({
  phase,
  snapshot,
  busy,
  cancelling,
  onCancel,
  method = 'yolo',
}: {
  phase: string | null;
  snapshot: TrainStatus | null;
  busy: boolean;
  cancelling: boolean;
  onCancel: () => void;
  method?: TrainMethod;
}): ReactNode {
  const progress = Math.min(100, Math.max(0, snapshot?.progress ?? 0));
  return (
    <div className="mt-3 flex flex-col gap-1.5 rounded-sm border border-line bg-raised/40 px-2 py-2 text-badge">
      <div className="flex items-center justify-between gap-2">
        <span className={busy ? 'text-pending' : 'text-dim'}>
          {PHASE_LABEL[phase ?? ''] ?? '启动中…'}
        </span>
        <span className="text-faint">
          Epoch {snapshot?.epoch ?? 0} / {snapshot?.epochs ?? 0}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-canvas">
        <div
          data-testid="train-progress-bar"
          className={busy ? 'h-full bg-brand transition-[width]' : 'h-full bg-confirmed transition-[width]'}
          style={{ width: `${Math.max(2, progress)}%` }}
        />
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-faint">{Math.round(progress)}%</span>
        {snapshot?.metrics ? (
          <span data-testid="train-metrics" className="truncate text-dim">
            {method === 'classifier'
              ? `当前 loss ${fmt(snapshot.metrics.loss)} · val acc ${fmt(snapshot.metrics.valAccuracy)} · acc ${fmt(snapshot.metrics.accuracy)}`
              : `当前 loss ${fmt(snapshot.metrics.loss)} · mAP50 ${fmt(snapshot.metrics.mAP50)} · mAP50-95 ${fmt(snapshot.metrics.mAP50_95)}`}
          </span>
        ) : null}
        {busy ? (
          <button
            type="button"
            data-testid="train-cancel"
            disabled={cancelling}
            onClick={onCancel}
            className="h-6 shrink-0 rounded-sm border border-line px-2 text-dim hover:bg-raised hover:text-fg disabled:opacity-40"
          >
            {cancelling ? '取消中…' : '取消训练'}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function fmt(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(3) : '-';
}
