/**
 * 训练会话状态：开始/取消/保存切换 + 终态返回设置。
 *
 * 从 TrainDialog 抽出的状态与动作，避免主弹窗行数超限；选择/参数仍由调用方组装。
 */
import { useState } from 'react';

import { messageOf } from '@/lib/errors';
import { trainCancel, trainStart, yoloSetModel, type TrainStartOptions } from '@/lib/rpc';

import { useTrainJob } from './use-train-job';

export function useTrainSession({
  canStart,
  buildOptions,
}: {
  canStart: () => boolean;
  buildOptions: () => TrainStartOptions;
}): {
  jobId: string | null;
  jobName: string;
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
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [switchedTo, setSwitchedTo] = useState<string | null>(null);
  const snapshot = useTrainJob(jobId);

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
      const started = await trainStart(buildOptions());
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
    setStartError(null);
    setSaveError(null);
    setSwitchedTo(null);
  };

  return {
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
  };
}
