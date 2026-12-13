/**
 * Jev 运行态：启动/停止 + 800ms 轮询 `jev.run.status`。
 *
 * 引擎拥有运行本身；切换页签不会停止它，重挂载后靠轮询恢复状态。
 * 与策略一样，别的设备/工作流的运行不能被这里误停。
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { messageOf } from '@/lib/errors';
import { jevRunStart, jevRunStatus, jevRunStop } from '@/lib/jev/jev-rpc';
import type { JevProviderConfig, JevRunStatus } from '@/lib/jev/types';
import { workflowRootKey } from '@/lib/workflow/workflow-root';
import { withDeviceSession } from '@/stores/session/transport';

const POLL_INTERVAL_MS = 800;

interface RunView {
  readonly target: string;
  readonly status: JevRunStatus | null;
  readonly pending: boolean;
  readonly error: string | null;
}

export function useJevRun(deviceId: string | undefined, workflowRoot: string) {
  const identity = JSON.stringify([deviceId, workflowRoot]);
  const current = useRef(identity);
  useEffect(() => {
    current.current = identity;
    return () => {
      current.current = '';
    };
  }, [identity]);
  const epoch = useRef(0);
  const [view, setView] = useState<RunView>({ target: identity, status: null, pending: false, error: null });
  const live = view.target === identity ? view : null;

  useEffect(() => {
    if (!deviceId || !workflowRoot) {
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async (): Promise<void> => {
      const token = epoch.current;
      try {
        const status = await withDeviceSession(deviceId, () => jevRunStatus({ deviceId, workflowRoot }));
        if (!cancelled && current.current === identity && token === epoch.current) {
          setView((previous) =>
            previous.target === identity && previous.pending
              ? previous
              : { target: identity, status, pending: false, error: status.error ?? null },
          );
        }
      } catch (cause) {
        const message = messageOf(cause);
        if (!cancelled && current.current === identity && token === epoch.current) {
          if (message.includes('设备未连接')) {
            // 设备没连时轮询必然失败：运行按钮会因为 ready=false 置灰，原始错误不糊到面板上
            setView({ target: identity, status: null, pending: false, error: null });
          } else {
            setView((previous) =>
              previous.target === identity && previous.pending
                ? previous
                : {
                    target: identity,
                    status: previous.target === identity ? previous.status : null,
                    pending: false,
                    error: message,
                  },
            );
          }
        }
      } finally {
        if (!cancelled) {
          timer = setTimeout(() => void poll(), POLL_INTERVAL_MS);
        }
      }
    };
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [deviceId, workflowRoot, identity]);

  const command = useCallback(
    async (kind: 'start' | 'stop', provider?: JevProviderConfig) => {
      if (!deviceId || !workflowRoot) {
        return;
      }
      if (kind === 'start' && !provider) {
        return;
      }
      const token = ++epoch.current;
      setView((previous) => ({
        target: identity,
        status: previous.target === identity ? previous.status : null,
        pending: true,
        error: null,
      }));
      try {
        const status = await withDeviceSession(deviceId, () => {
          if (kind === 'start') {
            if (!provider) {
              throw new Error('缺少 Jev 模型配置');
            }
            return jevRunStart({ deviceId, workflowRoot, provider });
          }
          return jevRunStop({
            deviceId,
            workflowRoot,
            ...(live?.status?.runId ? { runId: live.status.runId } : {}),
          });
        });
        if (current.current === identity && token === epoch.current) {
          epoch.current += 1; // 丢弃本轮命令期间已经发出的轮询请求
          setView({ target: identity, status, pending: false, error: status.error ?? null });
        }
      } catch (cause) {
        if (current.current === identity && token === epoch.current) {
          epoch.current += 1;
          setView((previous) => ({ ...previous, pending: false, error: messageOf(cause) }));
        }
      }
    },
    [deviceId, workflowRoot, identity, live?.status?.runId],
  );

  const status = live?.status ?? null;
  const sameWorkflow =
    !status?.workflowRoot || workflowRootKey(status.workflowRoot) === workflowRootKey(workflowRoot);
  return {
    status,
    running: Boolean(status?.running),
    sameWorkflow,
    pending: live?.pending ?? false,
    ready: Boolean(deviceId && workflowRoot && status),
    error: live?.error ?? null,
    step: status?.step,
    runId: status?.runId ?? null,
    start: (provider: JevProviderConfig) => command('start', provider),
    stop: () => command('stop'),
  };
}
