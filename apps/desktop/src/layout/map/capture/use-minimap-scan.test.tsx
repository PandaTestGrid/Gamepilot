import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { NavScanStatus } from '@/lib/rpc';
import type { NormRect } from '@/types';
import type * as NavigationStoreModule from '@/stores/navigation.store';
import { useMinimapScan } from './use-minimap-scan';

const rpc = vi.hoisted(() => ({ capture: vi.fn(), create: vi.fn(), start: vi.fn(), status: vi.fn(), stop: vi.fn(), cancel: vi.fn(), pause: vi.fn(), pick: vi.fn(), cancelPick: vi.fn() }));
vi.mock('@/lib/rpc', () => ({ captureNavFrame: rpc.capture, createNavMap: rpc.create, navScanStart: rpc.start, navScanStatus: rpc.status, navScanStop: rpc.stop, navScanCancel: rpc.cancel, navScanPause: rpc.pause }));
vi.mock('@/stores/navigation.store', () => ({ useNavigationStore: { getState: () => ({ requestRoiPick: rpc.pick, cancelRoiPick: rpc.cancelPick, setCaptureOverlay: vi.fn(), captureOverlay: null }) } }));
const roi: NormRect = [0.1, 0.2, 0.3, 0.4];
const status: NavScanStatus = { scanId: 's1', active: true, frames: 1, placed: 1, width: 40, height: 40, preview: 'scan', previewWidth: 40, previewHeight: 40, elapsedMs: 100, error: null };
const options = () => ({ deviceId: 'd1' as string | null, defaultName: '地图', onSaved: vi.fn<(id: string) => void | Promise<void>>(), onExit: vi.fn() });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  rpc.capture.mockResolvedValue({ image: 'preview', width: 20, height: 20 });
  rpc.start.mockResolvedValue({ scanId: 's1' });
  rpc.status.mockResolvedValue(status);
  rpc.stop.mockResolvedValue({ map: { id: 'm1' } });
  rpc.create.mockResolvedValue({ map: { id: 'm1' } });
  rpc.cancel.mockResolvedValue({ ok: true });
  rpc.pause.mockResolvedValue({ ...status, paused: true, state: 'paused' });
  rpc.pick.mockResolvedValue(roi);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

async function setup(pick = true) {
  const input = options();
  const hook = renderHook((props) => useMinimapScan(props), { initialProps: input });
  if (pick) await act(async () => { await hook.result.current.pickRoi(); });
  return { ...hook, input };
}

describe('capture lifecycle', () => {
  it('passes the selected saved map into continuation without creating a blank scan', async () => {
    const { result } = await setup();
    await act(async () => { await result.current.start('saved-map'); });
    expect(rpc.start).toHaveBeenCalledWith('d1', roi, 'manual', undefined, .5, .25, 'saved-map');
    expect(result.current.scanning).toBe(true);
  });
  it('cancels its pending picker on device change and ignores stale finally ownership', async () => {
    const pending = deferred<NormRect | null>();
    rpc.pick.mockReturnValueOnce(pending.promise);
    rpc.cancelPick.mockImplementation(() => pending.resolve(null));
    const { result, rerender, input } = await setup(false);
    let picking!: Promise<NormRect | null>;
    act(() => { picking = result.current.pickRoi(); });
    expect(result.current.operation).toBe('pick-roi');
    rerender({ ...input, deviceId: 'd2' });
    expect(rpc.cancelPick).toHaveBeenCalledWith(pending.promise);
    expect(result.current.busy).toBe(false);
    act(() => { result.current.setProfile('world-map'); });
    const starting = deferred<{ scanId: string }>();
    rpc.start.mockReturnValueOnce(starting.promise);
    let start!: Promise<void>;
    act(() => { start = result.current.start(); });
    await act(async () => { await picking; });
    expect(result.current.operation).toBe('start');
    expect(result.current.busy).toBe(true);
    await act(async () => { starting.resolve({ scanId: 's2' }); await start; });
    expect(result.current.operation).toBeNull();
  });
  it('cancels its pending picker on unmount without cancelling an unsaved scan', async () => {
    const pending = deferred<NormRect | null>();
    rpc.pick.mockReturnValueOnce(pending.promise);
    rpc.cancelPick.mockImplementation(() => pending.resolve(null));
    const { result, unmount } = await setup(false);
    let picking!: Promise<NormRect | null>;
    act(() => { picking = result.current.pickRoi(); });
    unmount();
    await picking;
    expect(rpc.cancelPick).toHaveBeenCalledWith(pending.promise);
    expect(rpc.cancel).not.toHaveBeenCalled();
  });
  it('does not cancel another panel newer picker when unmounted before the old promise settles', async () => {
    const { useNavigationStore } = await vi.importActual<typeof NavigationStoreModule>('@/stores/navigation.store');
    const store = useNavigationStore.getState();
    rpc.pick.mockImplementation(store.requestRoiPick);
    rpc.cancelPick.mockImplementation(store.cancelRoiPick);
    const { result, unmount } = await setup(false);
    let picking!: Promise<NormRect | null>;
    act(() => { picking = result.current.pickRoi(); });
    const newer = store.requestRoiPick();
    unmount();
    expect(useNavigationStore.getState().roiPickActive).toBe(true);
    store.commitRoi(roi);
    await expect(newer).resolves.toEqual(roi);
    await expect(picking).resolves.toBeNull();
  });
  it('releases picker operation when the existing Escape cancellation resolves null', async () => {
    const pending = deferred<NormRect | null>();
    rpc.pick.mockReturnValueOnce(pending.promise);
    const { result } = await setup(false);
    let picking!: Promise<NormRect | null>;
    act(() => { picking = result.current.pickRoi(); });
    expect(result.current.operation).toBe('pick-roi');
    await act(async () => { pending.resolve(null); await picking; });
    expect(result.current.operation).toBeNull();
    expect(result.current.roi).toBeNull();
  });
  it('reattaches an unsaved terminal session with its original ROI and allows saving', async () => {
    const originalRoi: NormRect = [.2, .3, .4, .5];
    rpc.start.mockResolvedValue({ scanId: 'old', resumed: true, roi: originalRoi, deviceId: 'd1', projectId: 'default' });
    rpc.status.mockResolvedValue({ ...status, scanId: 'old', active: false, state: 'stopped', preview: 'unsaved-result' });
    const { result } = await setup();
    await act(async () => { await result.current.start(); });
    expect(result.current.sourceRoi).toEqual(originalRoi);
    expect(result.current.status?.preview).toBe('unsaved-result');
    expect(result.current.error).toBe('');
    await act(async () => { await result.current.stop(); });
    expect(rpc.stop).toHaveBeenCalledWith('old', '地图');
  });
  it('does not cancel a recovered result when context changes during attachment', async () => {
    const pending = deferred<{ scanId: string; resumed: boolean }>();
    rpc.start.mockReturnValue(pending.promise);
    const { result, rerender, input } = await setup();
    let starting!: Promise<void>;
    act(() => { starting = result.current.start(); });
    rerender({ ...input, deviceId: 'd2' });
    await act(async () => { pending.resolve({ scanId: 'old', resumed: true }); await starting; });
    expect(rpc.cancel).not.toHaveBeenCalled();
  });
  it('publishes growing stitched previews before stop at the live refresh cadence', async () => {
    const { result } = await setup();
    await act(async () => { await result.current.start(); });
    rpc.status.mockResolvedValue({ ...status, frames: 2, placed: 2, width: 60, preview: 'grown', originX: -20, originY: 0, frameRect: { x: -20, y: 0, width: 40, height: 40 } });
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(result.current.status?.preview).toBe('grown');
    expect(result.current.status?.originX).toBe(-20);
    expect(result.current.scanning).toBe(true);
    expect(rpc.stop).not.toHaveBeenCalled();
  });
  it('retains only this session stitched image across empty polls and pause while binding original ROI', async () => {
    const { result, rerender, input } = await setup();
    await act(async () => { await result.current.start(); });
    expect(result.current.status?.preview).toBe('scan');
    rpc.status.mockResolvedValue({ ...status, preview: null });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(result.current.status?.preview).toBe('scan');
    rpc.pause.mockResolvedValue({ ...status, preview: null, paused: true });
    await act(async () => { await result.current.togglePause(); });
    expect(result.current.status?.preview).toBe('scan');
    rerender({ ...input, deviceId: 'd2' });
    expect(result.current.sourceDeviceId).toBe('d1'); expect(result.current.sourceRoi).toEqual(roi);
    await act(async () => { await result.current.cancel(); });
    rpc.start.mockResolvedValue({ scanId: 's2' }); rpc.status.mockResolvedValue({ ...status, scanId: 's2', preview: null });
    await act(async () => { await result.current.pickRoi(); });
    await act(async () => { await result.current.start(); });
    expect(result.current.status?.preview).toBeNull();
  });
  it('clears recovered poll transport failures without clearing operation or algorithm errors', async () => {
    rpc.status.mockRejectedValueOnce(new Error('poll transport failed'));
    const { result } = await setup();
    await act(async () => { await result.current.start(); });
    expect(result.current.error).toBe('poll transport failed');
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(result.current.error).toBe('');
    rpc.status.mockResolvedValue({ ...status, error: 'alignment failed' });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    rpc.status.mockRejectedValueOnce(new Error('second transport error'));
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(result.current.error).toBe('alignment failed');
    act(() => result.current.dismissError());
    expect(result.current.error).toBe('');
    rpc.status.mockResolvedValue(status);
    rpc.stop.mockRejectedValueOnce(new Error('save failed'));
    await act(async () => { await result.current.stop(); await vi.advanceTimersByTimeAsync(300); });
    expect(result.current.error).toBe('save failed');
  });
  it('requires an explicit manual capture ROI and only world-map supplies a default', async () => {
    const { result } = await setup(false);
    expect(result.current.roi).toBeNull();
    expect(result.current.roiPreview).toBeNull();
    await act(async () => { await result.current.start(); await result.current.capture(); });
    expect(rpc.start).not.toHaveBeenCalled();
    expect(rpc.capture).not.toHaveBeenCalled();
    act(() => result.current.setProfile('world-map'));
    expect(result.current.roi).toEqual([0.02, 0.12, 0.78, 0.66]);
    act(() => result.current.setProfile('manual'));
    expect(result.current.roi).toBeNull();
  });
  it('previews an explicitly picked manual ROI and refreshes explicitly', async () => {
    const { result } = await setup();
    expect(result.current.roiPreview).toBe('preview');
    expect(rpc.capture).toHaveBeenCalledWith('d1', roi);
    await act(async () => { await result.current.refreshPreview(); });
    expect(rpc.capture).toHaveBeenCalledTimes(2);
  });

  it('serializes slow polls and cleans up the timer and late reply', async () => {
    const pending = deferred<NavScanStatus>();
    rpc.status.mockReturnValue(pending.promise);
    const { result, unmount } = await setup();
    await act(async () => { await result.current.start(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
    expect(rpc.status).toHaveBeenCalledTimes(1);
    await act(async () => { pending.resolve(status); await pending.promise; });
    await act(async () => { await vi.advanceTimersByTimeAsync(99); });
    expect(rpc.status).toHaveBeenCalledTimes(1);
    unmount();
    await vi.advanceTimersByTimeAsync(1000);
    expect(rpc.status).toHaveBeenCalledTimes(1);
    expect(rpc.cancel).toHaveBeenCalledWith('s1');
  });

  it.each(['unmount', 'device'] as const)('cancels a late start after %s', async (change) => {
    const pending = deferred<{ scanId: string }>();
    rpc.start.mockReturnValue(pending.promise);
    const { result, rerender, input, unmount } = await setup();
    let starting!: Promise<void>;
    act(() => { starting = result.current.start(); });
    if (change === 'unmount') unmount(); else rerender({ ...input, deviceId: 'd2' });
    await act(async () => { pending.resolve({ scanId: 'orphan' }); await starting; });
    expect(rpc.cancel).toHaveBeenCalledWith('orphan');
    if (change === 'device') expect(result.current.scanning).toBe(false);
  });

  it('rejects old previews after device changes and away/back transitions', async () => {
    const old = deferred<{ image: string }>();
    rpc.capture.mockReturnValueOnce(old.promise);
    const { result, rerender, input } = await setup();
    act(() => { rerender({ ...input, deviceId: 'd2' }); });
    act(() => { rerender(input); });
    await act(async () => { old.resolve({ image: 'old device' }); await old.promise; });
    expect(result.current.roiPreview).toBeNull();
    await act(async () => { await result.current.pickRoi(); });
    expect(result.current.roiPreview).toBe('preview');
  });

  it('rejects a stale preview after mode changes and refreshes a repeated ROI pick', async () => {
    const old = deferred<{ image: string }>();
    rpc.capture.mockReturnValueOnce(old.promise);
    const { result } = await setup();
    act(() => result.current.setProfile('world-map'));
    await act(async () => { old.resolve({ image: 'old manual' }); await old.promise; });
    expect(result.current.roiPreview).toBe('preview');
    act(() => result.current.setProfile('manual'));
    await act(async () => { await result.current.pickRoi(); });
    const count = rpc.capture.mock.calls.length;
    await act(async () => { await result.current.pickRoi(); });
    expect(rpc.capture).toHaveBeenCalledTimes(count + 1);
  });

  it('invalidates ROI picks across devices and modes without changing the saved localization ROI', async () => {
    const old = deferred<NormRect | null>();
    rpc.pick.mockReturnValueOnce(old.promise);
    const { result, rerender, input } = await setup(false);
    let picking!: Promise<NormRect | null>;
    act(() => { picking = result.current.pickRoi(); });
    rerender({ ...input, deviceId: 'd2' });
    await act(async () => { old.resolve(roi); await picking; });
    expect(result.current.roi).toBeNull();

    act(() => { result.current.setProfile('world-map'); });
    expect(result.current.roi).toEqual([0.02, 0.12, 0.78, 0.66]);
    await act(async () => { await result.current.pickRoi(); });

  });

  it('keeps a manually picked capture region separate from the saved localization ROI', async () => {
    const { result, input } = await setup();
    const captureRoi: NormRect = [0, 0, 0.8, 0.8];
    rpc.pick.mockResolvedValue(captureRoi);
    await act(async () => { await result.current.pickRoi(); });
    expect(result.current.roi).toEqual(captureRoi);

    expect(input.onSaved).not.toHaveBeenCalled();
    await act(async () => { await result.current.start(); });
    expect(rpc.start).toHaveBeenCalledWith('d1', captureRoi, 'manual', undefined, .5, .25, undefined);
  });

  it('clears a picked ROI on device changes while retaining the original session source', async () => {
    const { result, rerender, input } = await setup();
    rpc.pick.mockResolvedValue([0, 0, 0.5, 0.5]);
    await act(async () => { await result.current.pickRoi(); });
    await act(async () => { await result.current.start(); });
    rerender({ ...input, deviceId: null });
    expect(result.current.roi).toBeNull();
    expect(result.current.sourceDeviceId).toBe('d1');
    await act(async () => { await result.current.start(); await result.current.capture(); });
    expect(rpc.start).toHaveBeenCalledTimes(1);
    await act(async () => { await result.current.stop(); });
    expect(rpc.stop).toHaveBeenCalledWith('s1', '地图');
  });

  it('retains the accumulated preview when background saving asks for retry', async () => {
    const { result, input } = await setup();
    await act(async () => { await result.current.start(); });
    rpc.stop.mockRejectedValueOnce(new Error('地图仍在保存，请稍后重试'));
    await act(async () => { await result.current.stop(); });
    expect(result.current.scanning).toBe(true);
    expect(result.current.status?.preview).toBe('scan');
    expect(input.onSaved).not.toHaveBeenCalled();
    await act(async () => { await result.current.stop(); });
    expect(result.current.scanning).toBe(false);
    expect(input.onSaved).toHaveBeenCalledOnce();
  });

  it('retains a failed save for retry and ignores late polls during stop', async () => {
    const polling = deferred<NavScanStatus>();
    const saving = deferred<{ map: { id: string } }>();
    rpc.status.mockReturnValueOnce(polling.promise);
    rpc.stop.mockReturnValueOnce(saving.promise);
    const { result, input } = await setup();
    await act(async () => { await result.current.start(); });
    let stopping!: Promise<void>;
    act(() => { stopping = result.current.stop(); });
    await act(async () => { polling.resolve({ ...status, error: 'late poll' }); await polling.promise; });
    expect(result.current.status).toBeNull();
    await act(async () => { saving.reject(new Error('save failed')); await stopping; });
    expect(result.current.scanning).toBe(true);
    expect(result.current.error).toBe('save failed');
    await act(async () => { await result.current.stop(); });
    expect(result.current.scanning).toBe(false);
    expect(input.onSaved).toHaveBeenCalledWith('m1');
  });

  it('retains a failed cancel and does not exit; retry succeeds', async () => {
    const { result, input } = await setup();
    await act(async () => { await result.current.start(); });
    rpc.cancel.mockRejectedValueOnce(new Error('cancel failed'));
    await act(async () => { await result.current.cancel(); });
    expect(result.current.scanning).toBe(true);
    expect(input.onExit).not.toHaveBeenCalled();
    expect(result.current.error).toBe('cancel failed');
    act(() => result.current.dismissError());
    expect(result.current.error).toBe('');
    await act(async () => { await result.current.cancel(); });
    expect(result.current.scanning).toBe(false);
    expect(input.onExit).toHaveBeenCalledOnce();
  });

  it('toggles pause, rejects a stale poll, and never overlaps a replacement poll', async () => {
    const polling = deferred<NavScanStatus>();
    rpc.status.mockReturnValueOnce(polling.promise);
    const { result } = await setup();
    await act(async () => { await result.current.start(); });
    await act(async () => { await result.current.togglePause(); });
    expect(rpc.pause).toHaveBeenLastCalledWith('s1', true);
    expect(result.current.status?.paused).toBe(true);
    expect(rpc.status).toHaveBeenCalledTimes(1);
    await act(async () => { polling.resolve(status); await polling.promise; });
    expect(result.current.status?.paused).toBe(true);
    await act(async () => { await result.current.togglePause(); });
    expect(rpc.pause).toHaveBeenLastCalledWith('s1', false);
  });

  it('clears recovered scan errors, keeps dismissed repeats hidden, and preserves operation errors', async () => {
    rpc.status.mockResolvedValue({ ...status, error: 'alignment failed' });
    const { result } = await setup();
    await act(async () => { await result.current.start(); });
    expect(result.current.error).toBe('alignment failed');
    act(() => result.current.dismissError());
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(result.current.error).toBe('');
    rpc.status.mockResolvedValue(status);
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    rpc.status.mockResolvedValue({ ...status, error: 'alignment failed' });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(result.current.error).toBe('alignment failed');
    rpc.status.mockResolvedValue(status);
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(result.current.error).toBe('');
    rpc.stop.mockRejectedValueOnce(new Error('save failed'));
    await act(async () => { await result.current.stop(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(result.current.error).toBe('save failed');
  });

  it('guards same-tick duplicate and competing operations synchronously', async () => {
    const pending = deferred<{ scanId: string }>();
    rpc.start.mockReturnValue(pending.promise);
    const { result } = await setup();
    rpc.pick.mockClear(); // Explicit setup selection is not a competing operation.
    let first!: Promise<void>;
    await act(async () => {
      first = result.current.start();
      await result.current.start(); await result.current.capture(); await result.current.pickRoi();
    });
    expect(rpc.start).toHaveBeenCalledTimes(1);
    expect(rpc.create).not.toHaveBeenCalled();
    expect(rpc.pick).not.toHaveBeenCalled();
    await act(async () => { pending.resolve({ scanId: 's1' }); await first; });
    expect(result.current.busy).toBe(false);
  });

  it('awaits latest onSaved; refresh failure is reported without resurrecting a saved session', async () => {
    const { result, rerender, input } = await setup();
    await act(async () => { await result.current.start(); });
    const refresh = deferred<void>();
    const onSaved = vi.fn(() => refresh.promise);
    rerender({ ...input, onSaved });
    let saving!: Promise<void>;
    act(() => { saving = result.current.stop(); });
    await act(async () => { await Promise.resolve(); });
    expect(result.current.scanning).toBe(false);
    expect(result.current.busy).toBe(true);
    await act(async () => { refresh.reject(new Error('refresh failed')); await saving; });
    expect(result.current.error).toBe('refresh failed');
    await act(async () => { await result.current.stop(); });
    expect(rpc.stop).toHaveBeenCalledTimes(1);
    expect(input.onSaved).not.toHaveBeenCalled();
  });
});
