import { useCallback, useEffect, useRef, useState } from 'react';

import { messageOf } from '@/lib/errors';
import { policyRunStart, policyRunStatus, policyRunStop, type PolicyRunState } from '@/lib/policy/policy-rpc';
import { workflowRootKey } from '@/lib/workflow/workflow-root';
import { withDeviceSession } from '@/stores/session/transport';

interface RunView {
  readonly target: string;
  readonly state: PolicyRunState | null;
  readonly pending: boolean;
  readonly error: string | null;
}

/** Engine owns the run; switching panes never stops it. Polling restores state after remount. */
export function usePolicyRun(deviceId: string | undefined, workflowRoot: string) {
  const identity = JSON.stringify([deviceId, workflowRoot]);
  const current = useRef(identity);
  useEffect(() => {
    current.current = identity;
    return () => { current.current = ''; };
  }, [identity]);
  const epoch = useRef(0);
  const [view, setView] = useState<RunView>({ target: identity, state: null, pending: false, error: null });
  const live = view.target === identity ? view : null;

  useEffect(() => {
    if (!deviceId || !workflowRoot) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const token = epoch.current;
      try {
        const state = await withDeviceSession(deviceId, () => policyRunStatus({ deviceId, workflowRoot }));
        if (!cancelled && current.current === identity && token === epoch.current) {
          setView((previous) => previous.target === identity && previous.pending ? previous :
            { target: identity, state, pending: false, error: state.error ?? null });
        }
      } catch (cause) {
        const message = messageOf(cause);
        if (!cancelled && current.current === identity && token === epoch.current) {
          if (message.includes('设备未连接')) {
            // 设备没连时轮询必然失败：这里不往面板上糊原始引擎错误；
            // 运行按钮会因为 ready=false 置灰，设备状态在设备栏/顶栏显示。
            setView({ target: identity, state: null, pending: false, error: null });
          } else {
            setView((previous) => previous.target === identity && previous.pending ? previous :
              { target: identity, state: previous.target === identity ? previous.state : null, pending: false, error: message });
          }
        }
      } finally {
        if (!cancelled) timer = setTimeout(() => void poll(), 800);
      }
    };
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [deviceId, workflowRoot, identity]);

  const command = useCallback(async (kind: 'start' | 'stop') => {
    if (!deviceId || !workflowRoot) return;
    const token = ++epoch.current;
    setView((previous) => ({ target: identity, state: previous.target === identity ? previous.state : null, pending: true, error: null }));
    try {
      const state = await withDeviceSession(deviceId, () =>
        (kind === 'start' ? policyRunStart : policyRunStop)({
          deviceId, workflowRoot,
          ...(kind === 'stop' && live?.state?.runId ? { runId: live.state.runId } : {}),
        }),
      );
      if (current.current === identity && token === epoch.current) {
        epoch.current += 1; // Discard polling requests started during this command.
        setView({ target: identity, state, pending: false, error: state.error ?? null });
      }
    } catch (cause) {
      if (current.current === identity && token === epoch.current) {
        epoch.current += 1;
        setView((previous) => ({ ...previous, pending: false, error: messageOf(cause) }));
      }
    }
  }, [deviceId, workflowRoot, identity, live?.state?.runId]);

  const state = live?.state ?? null;
  const sameWorkflow = !state?.workflowRoot || workflowRootKey(state.workflowRoot) === workflowRootKey(workflowRoot);
  return {
    state,
    running: Boolean(state?.running),
    sameWorkflow,
    pending: live?.pending ?? false,
    ready: Boolean(deviceId && workflowRoot && state),
    error: live?.error ?? null,
    start: () => command('start'),
    stop: () => command('stop'),
  };
}
