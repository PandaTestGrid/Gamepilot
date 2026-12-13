/**
 * 训练会话状态：开始/取消/保存切换 + 终态返回设置。
 *
 * 从 TrainDialog 抽出的状态与动作，避免主弹窗行数超限；选择/参数仍由调用方组装。
 */
import { useEffect, useState } from 'react';

import { messageOf } from '@/lib/errors';
import { trainCancel, trainCurrent, trainStart, yoloSetModel, type TrainStartOptions } from '@/lib/rpc';

import type { TrainTarget } from './train-target';
import { useTrainJob } from './use-train-job';

/** 训练对象由请求参数决定：classifier / yolo+mergeClasses（定位器） / 普通检测。 */
export function targetOfOptions(options: Pick<TrainStartOptions, 'method' | 'mergeClasses'>): TrainTarget {
  return options.method === 'classifier' ? 'classifier' : options.mergeClasses ? 'locator' : 'detect';
}

export function useTrainSession({
  active = true,
  canStart,
  buildOptions,
}: {
  /** 弹窗是否打开：打开时恢复正在跑的任务（jobId 只存在内存里，关掉就丢）。 */
  active?: boolean;
  canStart: () => boolean;
  buildOptions: () => TrainStartOptions;
}): {
  jobId: string | null;
  jobName: string;
  /** 当前任务的训练对象（决定图表系列、结果面板是否可「保存并切换」） */
  kind: TrainTarget;
  snapshot: ReturnType<typeof useTrainJob>;
  phase: string | null;
  busy: boolean;
  starting: boolean;
  startError: string | null;
  cancelling: boolean;
  saving: boolean;
  saveError: string | null;
  switchedTo: string | null;
  beginTrain: () => Promise<void>;
  cancelTrain: () => Promise<void>;
  saveAndSwitch: () => Promise<void>;
  backToSettings: () => void;
} {
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobName, setJobName] = useState('');
  const [kind, setKind] = useState<TrainTarget>('detect');
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [switchedTo, setSwitchedTo] = useState<string | null>(null);
  const snapshot = useTrainJob(jobId);

  // 打开弹窗时把「正在跑」的任务接回来：否则关掉弹窗后就只剩一句
  // 「已有训练任务在运行」，既看不到进度也没法取消。
  useEffect(() => {
    if (!active || jobId) {
      return;
    }
    let disposed = false;
    void trainCurrent()
      .then((job) => {
        if (disposed || !job) {
          return;
        }
        // 已经结束的任务不再弹回来：模型已经在模型列表里，恢复成设置页即可。
        if (job.state === 'done' || job.state === 'failed' || job.state === 'cancelled') {
          return;
        }
        setJobId(job.jobId);
        setJobName(job.model ?? '');
        setKind(job.method === 'classifier' ? 'classifier' : 'detect');
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, [active, jobId]);

  const phase = snapshot?.state ?? (jobId ? 'preparing' : null);
  const busy = jobId !== null && phase !== 'done' && phase !== 'failed' && phase !== 'cancelled';

  const beginTrain = async (): Promise<void> => {
    if (!canStart() || starting || busy) {
      return;
    }
    setStarting(true);
    setStartError(null);
    setSaveError(null);
    setSwitchedTo(null);
    try {
      const options = buildOptions();
      const started = await trainStart(options);
      setKind(started.method === 'classifier' ? 'classifier' : targetOfOptions(options));
      setJobId(started.jobId);
      setJobName(started.name);
    } catch (err) {
      setStartError(messageOf(err));
    } finally {
      setStarting(false);
    }
  };

  const cancelTrain = async (): Promise<void> => {
    if (!jobId || cancelling) {
      return;
    }
    setCancelling(true);
    try {
      await trainCancel(jobId);
    } catch (err) {
      setStartError(messageOf(err));
    } finally {
      setCancelling(false);
    }
  };

  const saveAndSwitch = async (): Promise<void> => {
    const model = snapshot?.model ?? jobName;
    if (!model || saving) {
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await yoloSetModel(model);
      setSwitchedTo(model);
    } catch (err) {
      setSaveError(messageOf(err));
    } finally {
      setSaving(false);
    }
  };

  const backToSettings = (): void => {
    setJobId(null);
    setJobName('');
    setKind('detect');
    setStartError(null);
    setSaveError(null);
    setSwitchedTo(null);
  };

  return {
    jobId,
    jobName,
    kind,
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
  };
}
