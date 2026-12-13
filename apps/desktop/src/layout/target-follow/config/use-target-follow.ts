import { useCallback, useEffect, useRef, useState } from 'react';
import { startTargetFollow, statusTargetFollow, stopTargetFollow, configureTargetFollow, type TargetTrackingPatch, type TargetFollowConfig, type TargetCenterConfig, type TargetMappedFollowConfig, type TargetForwardOnlyConfig, type TargetSnapshot } from '@/lib/rpc/nav-target';

/** After an engine restart the old run does not exist any more: nothing is left to poll or stop. */
const runGone = (error: unknown) => String(error).includes('目标跟随运行不存在');

/** Generation-bound requests: cancelled starts are stopped even if their RPC returns late. */
export function useTargetFollow(deviceId: string | null) {
  const [snapshot, setSnapshot] = useState<TargetSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lifecycle = useRef({ alive: true, generation: 0, runId: null as string | null, starting: false, polling: false, deviceId });
  const stop = useCallback(async () => {
    const state = lifecycle.current;
    state.generation++;
    const id = state.runId;
    if (!id) return;
    try {
      const result = await stopTargetFollow(id);
      if (state.alive && state.runId === id) setSnapshot(result);
      if (!result.active && state.runId === id) state.runId = null;
    } catch (e) {
      if (!state.alive) return;
      // Keeping the handle would show a run that cannot be stopped, lock the controls and keep every
      // panel waiting on it for good.
      if (runGone(e) && state.runId === id) { state.runId = null; setSnapshot(null); }
      setError(String(e));
    }
  }, []);
  useEffect(() => {
    const state = lifecycle.current;
    state.alive = true; state.deviceId = deviceId; state.generation++;
    const poll = async () => {
      const id = state.runId; const generation = state.generation;
      if (!id || state.polling) return;
      state.polling = true;
      try {
        const result = await statusTargetFollow(id);
        if (state.alive && state.runId === id && generation === state.generation) {
          setSnapshot(result);
          if (!result.active) state.runId = null;
        }
      } catch (e) {
        if (state.alive && state.runId === id && generation === state.generation) {
          if (runGone(e)) { state.runId = null; setSnapshot(null); setError('引擎已重启，上一次运行已结束'); }
          else { setError(String(e)); void stop(); }
        }
      } finally { state.polling = false; }
    };
    const tick = window.setInterval(() => { void poll(); }, 200);
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') void stop(); };
    window.addEventListener('keydown', escape);
    return () => {
      state.alive = false; state.generation++;
      window.clearInterval(tick); window.removeEventListener('keydown', escape);
      if (state.runId) void stopTargetFollow(state.runId).catch(() => undefined);
      state.runId = null;
    };
  }, [deviceId, stop]);
  const start = async (config: TargetFollowConfig | TargetCenterConfig | TargetMappedFollowConfig | TargetForwardOnlyConfig) => {
    const state = lifecycle.current; const generation = state.generation;
    if (!deviceId || config.deviceId !== deviceId || state.starting || state.runId) return;
    state.starting = true; setBusy(true); setError('');
    try {
      const result = await startTargetFollow(config);
      if (!state.alive || generation !== state.generation) {
        // Preserve the handle before attempting cancellation: a failed stop must
        // not hide a still-owned backend run or enable a second start.
        const currentDevice = state.alive && state.deviceId === config.deviceId;
        if (currentDevice && result.active) { state.runId = result.runId; setSnapshot(result); }
        const stopped = await stopTargetFollow(result.runId);
        if (currentDevice && state.alive && state.deviceId === config.deviceId) {
          state.runId = stopped.active ? result.runId : null;
          setSnapshot(stopped.active ? stopped : null);
        }
        return;
      }
      state.runId = result.active ? result.runId : null; setSnapshot(result);
    } catch (e) { if (state.alive) setError(String(e)); }
    finally { state.starting = false; if (state.alive) setBusy(false); }
  };
  const configureQueue = useRef<Promise<unknown>>(Promise.resolve());
  const configure = (thresholds: TargetTrackingPatch) => {
    const state = lifecycle.current;
    const id = state.runId; const generation = state.generation;
    if (!id) return Promise.resolve();
    const request = configureQueue.current.then(async () => {
      if (!state.alive || state.runId !== id || state.generation !== generation) return;
      try {
        await configureTargetFollow(id, thresholds);
        // Normal status polling supplies the next frame; never replace it with a
        // potentially older configure response.
        if (state.alive && state.runId === id && state.generation === generation) setError('');
      } catch (e) { if (state.alive && state.runId === id && state.generation === generation) setError(String(e)); }
    });
    configureQueue.current = request;
    return request;
  };
  return { snapshot, busy, error, start, stop, configure };
}
