/**
 * 训练结果区：完成（保存并切换）、失败（原因 + 重试）、取消（未保存模型）三种终态。
 *
 * 从 TrainDialog 抽出，控制主弹窗行数；纯展示 + 回调。
 * 定位器 / 分类器不是全局检测模型（yolo.model.set 不适用）：canSwitch=false 时只显示结果与「完成」。
 */
import { Loader2, Save } from 'lucide-react';
import type { ReactNode } from 'react';

export function TrainResultPanel({
  done,
  failed,
  cancelled,
  modelName,
  parent,
  error,
  starting,
  canTrain,
  saving,
  saveError,
  switchedTo,
  onSave,
  onRetry,
  canSwitch = true,
  onFinish,
}: {
  readonly done: boolean;
  readonly failed: boolean;
  readonly cancelled: boolean;
  readonly modelName: string;
  readonly parent?: string;
  readonly error?: string;
  readonly starting: boolean;
  readonly canTrain: boolean;
  readonly saving: boolean;
  readonly saveError: string | null;
  readonly switchedTo: string | null;
  readonly onSave: () => void;
  readonly onRetry: () => void;
  /** 默认 true；false = 不提供「保存并切换」 */
  readonly canSwitch?: boolean;
  readonly onFinish?: () => void;
}): ReactNode {
  if (done) {
    return (
      <div className="mt-3 flex flex-col gap-2 rounded-sm border border-confirmed/40 bg-confirmed/5 px-2 py-2 text-badge">
        <span className="text-confirmed">
          训练完成 · {modelName}
          {parent ? `（基于 ${parent} 继续训练）` : ''}
        </span>
        {!canSwitch ? (
          onFinish ? (
            <button
              type="button"
              data-testid="train-finish"
              onClick={onFinish}
              className="h-7 w-fit rounded-sm border border-line px-3 text-dim hover:bg-raised hover:text-fg"
            >
              完成
            </button>
          ) : null
        ) : switchedTo ? (
          <span data-testid="train-switched" className="text-confirmed">
            已切换到 {switchedTo}
          </span>
        ) : (
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="train-save"
              disabled={saving}
              onClick={onSave}
              className="flex h-7 items-center gap-1.5 rounded-sm border border-brand/50 px-3 text-brand hover:bg-brand/10 disabled:opacity-40"
            >
              {saving ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Save className="size-3.5" strokeWidth={1.75} />
              )}
              {saving ? '保存中…' : '保存并切换'}
            </button>
            {saveError ? <span className="text-failed">{saveError}</span> : null}
          </div>
        )}
      </div>
    );
  }
  if (!failed && !cancelled) {
    return null;
  }
  return (
    <div className="mt-3 flex flex-col gap-2 rounded-sm border border-failed/40 bg-failed/5 px-2 py-2 text-badge">
      <span className="text-failed">
        {cancelled ? '训练已取消（未保存模型）' : `训练失败：${error ?? '未知原因'}`}
      </span>
      <button
        type="button"
        data-testid="train-retry"
        disabled={starting || !canTrain}
        onClick={onRetry}
        className="h-7 w-fit rounded-sm border border-line px-2 text-dim hover:bg-raised hover:text-fg disabled:opacity-40"
      >
        {starting ? '重新开始…' : '重试'}
      </button>
    </div>
  );
}
