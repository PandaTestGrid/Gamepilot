import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useTargetFollow } from './use-target-follow';
import type { TargetSnapshot } from '@/lib/rpc/nav-target';
const api = vi.hoisted(() => ({ start: vi.fn(), status: vi.fn(), stop: vi.fn(), configure: vi.fn() }));
vi.mock('@/lib/rpc/nav-target', () => ({ startTargetFollow: api.start, statusTargetFollow: api.status, stopTargetFollow: api.stop, configureTargetFollow: api.configure }));
const running: TargetSnapshot = { runId: 'r', state: 'following', active: true, error: null };
const config = { deviceId: 'd', targetRoi: [.2, .2, .1, .1] as const, joystick: { center: [.2, .7] as const, radius: .08 }, calibrated: true as const, maxSeconds: 60 };
const deferred = <T>() => { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { resolve, promise }; };
beforeEach(() => { vi.clearAllMocks(); vi.useFakeTimers(); api.start.mockResolvedValue(running); api.stop.mockResolvedValue({ ...running, active: false, state: 'stopped' }); });
afterEach(() => { vi.useRealTimers(); });
it('Escape cancels a start that has not returned yet and stops the late run', async () => {
  const pending = deferred<TargetSnapshot>(); api.start.mockReturnValue(pending.promise);
  const hook = renderHook(() => useTargetFollow('d'));
  let task!: Promise<void>;
  act(() => { task = hook.result.current.start(config); });
  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  await act(async () => { pending.resolve(running); await task; });
  expect(api.stop).toHaveBeenCalledWith('r');
  expect(hook.result.current.snapshot).toBeNull();
  expect(hook.result.current.busy).toBe(false);
});
it('retains late run handle when cancellation stop fails and allows retry', async () => {
  const pending = deferred<TargetSnapshot>(); api.start.mockReturnValue(pending.promise);
  api.stop.mockRejectedValueOnce(new Error('release failed'));
  const hook = renderHook(() => useTargetFollow('d'));
  let task!: Promise<void>;
  act(() => { task = hook.result.current.start(config); });
  await act(async () => { await hook.result.current.stop(); pending.resolve(running); await task; });
  expect(hook.result.current.snapshot?.active).toBe(true);
  expect(hook.result.current.error).toContain('release failed');
  await act(async () => { await hook.result.current.start(config); });
  expect(api.start).toHaveBeenCalledTimes(1);
  await act(async () => { await hook.result.current.stop(); });
  expect(hook.result.current.snapshot?.active).toBe(false);
});
it('unmount stops a run returned by an outstanding start', async () => {
  const pending = deferred<TargetSnapshot>(); api.start.mockReturnValue(pending.promise);
  const hook = renderHook(() => useTargetFollow('d'));
  let task!: Promise<void>;
  act(() => { task = hook.result.current.start(config); });
  hook.unmount(); pending.resolve(running); await task;
  expect(api.stop).toHaveBeenCalledWith('r');
});
it('serializes polling so slow status requests do not pile up', async () => {
  const pending = deferred<TargetSnapshot>(); api.status.mockReturnValue(pending.promise);
  const hook = renderHook(() => useTargetFollow('d'));
  await act(async () => { await hook.result.current.start(config); });
  act(() => { vi.advanceTimersByTime(1000); });
  expect(api.status).toHaveBeenCalledTimes(1);
  await act(async () => { pending.resolve(running); await Promise.resolve(); });
  hook.unmount();
});
it('ignores late status after an acknowledged stop', async () => {
  const pending = deferred<TargetSnapshot>(); api.status.mockReturnValue(pending.promise);
  const hook = renderHook(() => useTargetFollow('d'));
  await act(async () => { await hook.result.current.start(config); });
  act(() => { vi.advanceTimersByTime(200); });
  await act(async () => { await hook.result.current.stop(); pending.resolve(running); });
  expect(hook.result.current.snapshot?.active).toBe(false);
});

it('lets go of a run the engine no longer has (engine restarted) instead of showing it as running forever', async () => {
  api.status.mockRejectedValue(new Error('目标跟随运行不存在'));
  const hook = renderHook(() => useTargetFollow('d'));
  await act(async () => { await hook.result.current.start(config); });
  expect(hook.result.current.snapshot?.active).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  expect(hook.result.current.snapshot).toBeNull();
  expect(hook.result.current.error).toContain('引擎已重启');
  expect(api.stop).not.toHaveBeenCalled();             // there is nothing to stop
  const polled = api.status.mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(api.status.mock.calls.length).toBe(polled);   // and nothing left to poll
  await act(async () => { await hook.result.current.start(config); });
  expect(api.start).toHaveBeenCalledTimes(2);          // a new run may start
  hook.unmount();
});
it('an ordinary status failure still stops the run it cannot read', async () => {
  api.status.mockRejectedValue(new Error('network down'));
  const hook = renderHook(() => useTargetFollow('d'));
  await act(async () => { await hook.result.current.start(config); });
  await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  expect(api.stop).toHaveBeenCalledWith('r');
  expect(hook.result.current.error).toContain('network down');
  hook.unmount();
});
it('stop on a run the engine no longer has clears it', async () => {
  api.stop.mockRejectedValueOnce(new Error('目标跟随运行不存在'));
  const hook = renderHook(() => useTargetFollow('d'));
  await act(async () => { await hook.result.current.start(config); });
  await act(async () => { await hook.result.current.stop(); });
  expect(hook.result.current.snapshot).toBeNull();
});
