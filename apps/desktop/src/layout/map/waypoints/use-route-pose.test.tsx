import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { NavPose, NavRoute, NavWaypoint } from '@/lib/rpc';
import type { NormRect } from '@/types';
import { useRoutePose } from './use-route-pose';

const rpc = vi.hoisted(() => ({ plan: vi.fn(), locate: vi.fn() }));
vi.mock('@/lib/rpc', () => ({ planNavRoute: rpc.plan, locateNavPose: rpc.locate }));
const options = () => ({ mapId: 'm1' as string | null, deviceId: 'd1' as string | null,
  waypoints: [{ id: 'a', name: '起点', x: 1, y: 2 }, { id: 'b', name: '终点', x: 3, y: 4 }] as readonly NavWaypoint[],
  processingKey: 'p1', roi: [0.1, 0.2, 0.3, 0.4] as NormRect | null });
const route: NavRoute = { mapId: 'm1', route: [[1, 2], [3, 4]], length: 2 };
const pose: NavPose = { mapId: 'm1', found: true, x: 4, y: 5 };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
beforeEach(() => {
  vi.clearAllMocks();
  rpc.plan.mockResolvedValue(route);
  rpc.locate.mockResolvedValue(pose);
});

describe('route and pose context isolation', () => {
  it('plans coordinate-only waypoints and locates with the saved ROI', async () => {
    const input = options();
    const { result } = renderHook(() => useRoutePose(input));
    await act(async () => { await result.current.plan(); await result.current.locate(); });
    expect(rpc.plan).toHaveBeenCalledWith('m1', [{ x: 1, y: 2 }, { x: 3, y: 4 }], undefined, { margin: 0, gridSize: 1 });
    expect(rpc.locate).toHaveBeenCalledWith('m1', { deviceId: 'd1', roi: input.roi });
    expect(result.current.route).toEqual(route.route);
    expect(result.current.pose).toEqual(pose);
    expect(result.current.busy).toBe(false);
  });

  it.each(['map', 'device', 'disconnect', 'waypoint', 'processing', 'roi'] as const)('rejects late plan and locate after %s changes', async (change) => {
    const planning = deferred<NavRoute>();
    const locating = deferred<NavPose>();
    rpc.plan.mockReturnValue(planning.promise);
    rpc.locate.mockReturnValue(locating.promise);
    const input = options();
    const { result, rerender } = renderHook((props) => useRoutePose(props), { initialProps: input });
    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => { first = result.current.plan(); second = result.current.locate(); });
    const next = { ...input, ...(change === 'map' ? { mapId: 'm2' } : change === 'device' ? { deviceId: 'd2' } :
      change === 'disconnect' ? { deviceId: null } : change === 'processing' ? { processingKey: 'p2' } :
      change === 'roi' ? { roi: null } : { waypoints: [{ ...input.waypoints[0]!, x: 10 }, input.waypoints[1]!] }) };
    rerender(next);
    expect(result.current.busy).toBe(false);
    expect(result.current.route).toEqual([]);
    expect(result.current.pose).toBeNull();
    await act(async () => { planning.resolve(route); locating.resolve(pose); await Promise.all([first, second]); });
    expect(result.current.route).toEqual([]);
    expect(result.current.pose).toBeNull();
    expect(result.current.error).toBe('');
  });

  it('does not resurrect old results after switching away and back to identical context', async () => {
    const pending = deferred<NavRoute>();
    rpc.plan.mockReturnValue(pending.promise);
    const input = options();
    const { result, rerender } = renderHook((props) => useRoutePose(props), { initialProps: input });
    let request!: Promise<void>;
    act(() => { request = result.current.plan(); });
    rerender({ ...input, mapId: 'm2' });
    rerender(input);
    await act(async () => { pending.resolve(route); await request; });
    expect(result.current.route).toEqual([]);
    expect(result.current.busy).toBe(false);
  });

  it('does not resurrect already-completed results on revisiting the same context', async () => {
    const input = options();
    const { result, rerender } = renderHook((props) => useRoutePose(props), { initialProps: input });
    await act(async () => { await result.current.plan(); await result.current.locate(); });
    rerender({ ...input, mapId: 'm2' });
    rerender(input);
    expect(result.current.route).toEqual([]);
    expect(result.current.pose).toBeNull();
  });

  it('does not issue RPC without a map or connected device', async () => {
    const input = options();
    const { result, rerender } = renderHook((props) => useRoutePose(props), { initialProps: { ...input, deviceId: null } });
    await act(async () => { await result.current.locate(); });
    expect(rpc.locate).not.toHaveBeenCalled();
    expect(result.current.error).toBe('没有已连接的设备');
    rerender({ ...input, mapId: null, deviceId: null });
    await act(async () => { await result.current.plan(); await result.current.locate(); });
    expect(rpc.plan).not.toHaveBeenCalled();
    expect(result.current.error).toBe('');
  });

  it('clear invalidates pending success and error, and permits a new request immediately', async () => {
    const oldPlan = deferred<NavRoute>();
    const oldPose = deferred<NavPose>();
    rpc.plan.mockReturnValueOnce(oldPlan.promise);
    rpc.locate.mockReturnValueOnce(oldPose.promise);
    const { result } = renderHook(() => useRoutePose(options()));
    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => { first = result.current.plan(); second = result.current.locate(); });
    act(() => result.current.clear());
    await act(async () => { await result.current.plan(); });
    await act(async () => { oldPlan.resolve({ ...route, route: [[99, 99]] }); oldPose.reject(new Error('旧失败')); await Promise.all([first, second]); });
    expect(result.current.route).toEqual(route.route);
    expect(result.current.error).toBe('');
    expect(result.current.busy).toBe(false);
  });

  it('keeps busy while either concurrent operation remains pending and latest same-kind result wins', async () => {
    const first = deferred<NavRoute>();
    const second = deferred<NavRoute>();
    const locating = deferred<NavPose>();
    rpc.plan.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    rpc.locate.mockReturnValue(locating.promise);
    const { result } = renderHook(() => useRoutePose(options()));
    let one!: Promise<void>; let two!: Promise<void>; let three!: Promise<void>;
    act(() => { one = result.current.plan(); two = result.current.plan(); three = result.current.locate(); });
    await act(async () => { second.resolve(route); await two; });
    expect(result.current.busy).toBe(true);
    await act(async () => { first.resolve({ ...route, route: [[99, 99]] }); locating.resolve(pose); await Promise.all([one, three]); });
    expect(result.current.route).toEqual(route.route);
    expect(result.current.busy).toBe(false);
  });

  it('replaces a successful pose with an explicit not-found response', async () => {
    const { result } = renderHook(() => useRoutePose(options()));
    await act(async () => { await result.current.locate(); });
    rpc.locate.mockResolvedValue({ mapId: 'm1', found: false });
    await act(async () => { await result.current.locate(); });
    expect(result.current.pose).toEqual({ mapId: 'm1', found: false });
  });

  it('isolates errors and old failures cannot clear newer busy state', async () => {
    const old = deferred<NavRoute>();
    const current = deferred<NavRoute>();
    rpc.plan.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const input = options();
    const { result, rerender } = renderHook((props) => useRoutePose(props), { initialProps: input });
    let one!: Promise<void>; let two!: Promise<void>;
    act(() => { one = result.current.plan(); });
    rerender({ ...input, processingKey: 'p2' });
    act(() => { two = result.current.plan(); });
    await act(async () => { old.reject(new Error('旧错误')); await one; });
    expect(result.current.error).toBe('');
    expect(result.current.busy).toBe(true);
    await act(async () => { current.reject(new Error('当前错误')); await two; });
    expect(result.current.error).toBe('当前错误');
    rerender({ ...input, processingKey: 'p3' });
    expect(result.current.error).toBe('');
  });
});
