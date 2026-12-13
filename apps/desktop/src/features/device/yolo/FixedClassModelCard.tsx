/**
 * detect（训练模型）模式的「固定类别模型」卡：
 * 类别固定在权重里、示例不参与；只能切换模型 / 训练新模型 / 删除。
 */
import { FolderDown, Loader2, Sparkles, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import { messageOf } from '@/lib/errors';
import { modelRemove, type YoloModelDetail } from '@/lib/rpc';

export function FixedClassModelCard({
  modelName,
  detail,
  busy,
  onSwitch,
  onTrain,
  onChanged,
}: {
  readonly modelName: string;
  readonly detail: YoloModelDetail | null;
  readonly busy: boolean;
  readonly onSwitch: () => void;
  readonly onTrain: () => void;
  readonly onChanged: () => void;
}): ReactNode {
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const classes = detail?.classes ?? [];
  const metrics = detail?.metrics;

  const remove = async (): Promise<void> => {
    if (!modelName || removing) {
      return;
    }
    setRemoving(true);
    setError(null);
    try {
      await modelRemove(modelName);
      setConfirming(false);
      onChanged();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setRemoving(false);
    }
  };

  return (
    <section
      data-testid="yolo-fixed-model-card"
      className="flex flex-col gap-1.5 rounded-sm border border-brand/30 bg-brand/5 px-2 py-2 text-badge"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-fg">固定类别模型</span>
        <span className="shrink-0 rounded-sm border border-brand/40 px-1 text-[10px] text-brand">
          训练模型
        </span>
      </div>
      <p className="truncate text-dim" title={modelName}>
        当前：{modelName || '(未选择)'}
        {detail?.base ? ` · 基座 ${detail.base}` : ''}
      </p>

      <div data-testid="yolo-fixed-classes" className="flex flex-wrap items-center gap-1">
        {classes.length > 0 ? (
          classes.map((label) => (
            <span
              key={label}
              className="rounded-sm border border-line bg-canvas px-1 text-[10px] text-dim"
            >
              {label}
            </span>
          ))
        ) : (
          <span className="text-[10px] text-faint">类别信息不可用（旧模型/引擎未返回）</span>
        )}
      </div>

      {metrics && (metrics.mAP50 !== undefined || metrics.mAP50_95 !== undefined) ? (
        <p data-testid="yolo-fixed-metrics" className="text-[10px] text-dim">
          mAP50 {fmt(metrics.mAP50)} · mAP50-95 {fmt(metrics.mAP50_95)}
        </p>
      ) : null}

      <p className="text-[10px] leading-snug text-pending">
        类别已固定在权重里，示例不参与；新目标需重新训练。
      </p>

      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          data-testid="yolo-model-switch"
          disabled={busy}
          onClick={onSwitch}
          className="flex h-6 items-center gap-1 rounded-sm border border-line px-2 text-[10px] text-dim hover:bg-raised hover:text-fg disabled:opacity-40"
        >
          <FolderDown className="size-3" strokeWidth={1.75} />
          切换模型…
        </button>
        <button
          type="button"
          data-testid="yolo-fixed-train"
          disabled={busy}
          onClick={onTrain}
          className="flex h-6 items-center gap-1 rounded-sm border border-line px-2 text-[10px] text-dim hover:bg-raised hover:text-fg disabled:opacity-40"
        >
          <Sparkles className="size-3" strokeWidth={1.75} />
          训练新模型…
        </button>
        {confirming ? (
          <>
            <button
              type="button"
              data-testid="yolo-fixed-remove-confirm"
              disabled={removing}
              onClick={() => void remove()}
              className="flex h-6 items-center gap-1 rounded-sm border border-failed/60 px-2 text-[10px] text-failed hover:bg-failed/10 disabled:opacity-40"
            >
              {removing ? <Loader2 className="size-3 animate-spin" /> : <Trash2 className="size-3" />}
              确认删除
            </button>
            <button
              type="button"
              onClick={() => setConfirming(false)}
              className="h-6 rounded-sm border border-line px-2 text-[10px] text-faint hover:bg-raised"
            >
              取消
            </button>
          </>
        ) : (
          <button
            type="button"
            data-testid="yolo-fixed-remove"
            disabled={busy || !modelName}
            onClick={() => setConfirming(true)}
            title="当前模型不能删：先切换到别的模型"
            className="flex h-6 items-center gap-1 rounded-sm border border-line px-2 text-[10px] text-dim hover:bg-raised hover:text-fg disabled:opacity-40"
          >
            <Trash2 className="size-3" strokeWidth={1.75} />
            删除模型…
          </button>
        )}
      </div>
      {error ? (
        <p data-testid="yolo-fixed-remove-error" className="text-[10px] text-failed">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function fmt(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(3) : '-';
}
