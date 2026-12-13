/**
 * 训练日志（前端收集）：把 `model.train.progress` 的 state/epoch/message 追加成日志行。
 *
 * 与 `useTrainJob` 监听同一事件通道；行数封顶 200，按时间戳前缀，自动滚到底由面板负责。
 */
import { useEffect, useState } from 'react';

import { onEngineMessage } from '@/lib/rpc';

const MAX_LINES = 200;

function stamp(): string {
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

export function useTrainLog(jobId: string | null): readonly string[] {
  const [log, setLog] = useState<{ jobId: string; lines: string[] } | null>(null);

  useEffect(() => {
    if (!jobId) {
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void onEngineMessage((method, params) => {
      if (method !== 'model.train.progress') {
        return;
      }
      const value = params as {
        jobId?: string;
        state?: string;
        epoch?: number;
        epochs?: number;
        message?: string;
      };
      if (value.jobId !== jobId) {
        return;
      }
      const detail = value.message ? ` · ${value.message}` : '';
      const metric =
        typeof value.epoch === 'number' && value.epoch > 0
          ? ` epoch ${value.epoch}/${value.epochs ?? '?'}`
          : '';
      setLog((current) => {
        const previous = current?.jobId === jobId ? current.lines : [];
        const next = [...previous, `[${stamp()}] ${value.state ?? 'training'}${metric}${detail}`];
        return { jobId, lines: next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next };
      });
    })
      .then((stop) => {
        if (disposed) {
          stop();
        } else {
          unlisten = stop;
        }
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [jobId]);

  return jobId && log?.jobId === jobId ? log.lines : [];
}
