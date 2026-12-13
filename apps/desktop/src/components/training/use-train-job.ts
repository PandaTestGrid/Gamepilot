/**
 * 订阅一次训练任务的进度（`model.train.progress`）。
 *
 * 沿用现有引擎事件通道（`onEngineMessage`，和 `yolo.progress` 同一套分发），
 * 不新造事件总线：本 hook 只在弹窗挂载时注册监听，并按 jobId 过滤。
 *
 * 曲线数据：
 *   - 启动后用 `model.train.status` 拉一次权威快照（含 `history` 与 `dataset`）兜底；
 *   - 之后每个 progress 事件把「该 epoch 的 metrics」合并进 history（**按 epoch 去重**，
 *     同一个 epoch 的重复/更新事件覆盖旧值，不重复画点）；
 *   - 换任务（重试/新训练）时旧 jobId 的快照直接丢弃，曲线从头开始；
 *   - method / 
eport（分类器完成报告）按任务保留，不被后续缺省它们的事件抹掉。
 */
import { useEffect, useState } from 'react';

import {
  onEngineMessage,
  trainStatus,
  type TrainHistoryEntry,
  type TrainProgress,
  type TrainStatus,
} from '@/lib/rpc';

/** 合并两份 history：按 epoch 唯一，后到的覆盖先到的，并按 epoch 升序。 */
export function mergeTrainHistory(
  first: readonly TrainHistoryEntry[],
  second: readonly TrainHistoryEntry[],
): TrainHistoryEntry[] {
  const byEpoch = new Map<number, TrainHistoryEntry>();
  for (const entry of [...first, ...second]) {
    byEpoch.set(entry.epoch, entry);
  }
  return [...byEpoch.values()].sort((a, b) => a.epoch - b.epoch);
}

export function useTrainJob(jobId: string | null): TrainStatus | null {
  const [snapshot, setSnapshot] = useState<TrainStatus | null>(null);

  useEffect(() => {
    if (!jobId) {
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const apply = (value: TrainProgress | TrainStatus): void => {
      if (disposed || value.jobId !== jobId) {
        return;
      }
      setSnapshot((prev) => {
        const sameJob = prev?.jobId === value.jobId;
        const prevHistory = sameJob ? prev.history : [];
        const statusHistory = 'history' in value ? value.history : [];
        const progressEntry: TrainHistoryEntry[] =
          !('history' in value) && value.metrics && value.epoch > 0
            ? [{ epoch: value.epoch, ...value.metrics }]
            : [];
        return {
          jobId: value.jobId,
          state: value.state,
          epoch: value.epoch,
          epochs: value.epochs,
          progress: value.progress,
          metrics: value.metrics,
          model: value.model,
          parent: value.parent,
          error: value.error,
          // method / report 只在个别事件里出现（done 才带 report）：后到的缺省值不能抹掉先到的
          method: value.method ?? (sameJob ? prev.method : undefined),
          report: value.report ?? (sameJob ? prev.report : undefined),
          history: mergeTrainHistory(prevHistory, [...statusHistory, ...progressEntry]),
          dataset: 'dataset' in value ? value.dataset : sameJob ? prev.dataset : { images: 0, classes: 0 },
        };
      });
    };
    void onEngineMessage((method, params) => {
      if (method !== 'model.train.progress') {
        return;
      }
      apply(params as unknown as TrainProgress);
    })
      .then((stop) => {
        if (disposed) {
          stop();
        } else {
          unlisten = stop;
        }
      })
      .catch(() => undefined);
    void trainStatus(jobId)
      .then((status) => apply(status))
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [jobId]);

  // 换了任务时旧快照不能串台（新任务的快照到达前先显示"启动中"）
  return jobId && snapshot?.jobId === jobId ? snapshot : null;
}
