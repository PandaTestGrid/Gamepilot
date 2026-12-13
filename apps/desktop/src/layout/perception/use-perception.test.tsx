import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PerceptionObservation, PerceptionProfile } from '@/lib/rpc/nav-perception';
import { usePerception } from './use-perception';

const rpc = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn(), observe: vi.fn(), capture: vi.fn() }));
vi.mock('@/lib/rpc/nav-perception', () => ({ loadNavPerception: rpc.load, saveNavPerception: rpc.save, observeNavPerception: rpc.observe }));
vi.mock('@/lib/rpc/nav', () => ({ captureNavFrame: rpc.capture }));
vi.mock('./frozen-frame', () => ({ freezeCapturedFrame: (shot: { image: string; width: number; height: number }) => Promise.resolve(shot) }));
const profile = (): PerceptionProfile => ({ version: 1, revision: 1, mapId: 'm1', roi: [0, 0, 1, 1], activeTargetId: 't1', targets: [{ id: 't1', name: '玩家', samples: [{ id: 's1', image: 'frozen', width: 200, height: 100, polygon: [[0, 0], [1, 0], [0, 1]], center: [0.5, 0.5], tip: [1, 0.5] }] }] });
const observation = (): PerceptionObservation => ({ mapId: 'm1', profileRevision: 1, targetId: 't1', status: 'matched', image: 'observed', width: 200, height: 100, candidates: [] });
const options = { mapId: 'm1', deviceId: 'd1', connected: true };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }
async function setup() { const hook = renderHook((props) => usePerception(props), { initialProps: options }); await waitFor(() => expect(hook.result.current.profile).not.toBeNull()); return hook; }
beforeEach(() => {
  vi.clearAllMocks();
  rpc.load.mockResolvedValue({ profile: profile() });
  rpc.save.mockImplementation((_id: string, revision: number, p: PerceptionProfile) => Promise.resolve({ profile: { ...p, revision: revision + 1 } }));
  rpc.observe.mockResolvedValue(observation());
  rpc.capture.mockResolvedValue({ image: 'frozen', width: 200, height: 100 });
});

describe('device perception without maps', () => {
  it('discards a delayed device profile after switching devices', async () => {
    const pending = deferred<{ profile: PerceptionProfile }>();
    rpc.load.mockImplementation((scope: { deviceId: string }) => scope.deviceId === 'd1' ? pending.promise : Promise.resolve({ profile: { ...profile(), mapId: null, deviceId: scope.deviceId } }));
    const hook = renderHook(({ deviceId }) => usePerception({ mapId: null, deviceId, connected: true, scope: 'device' }), { initialProps: { deviceId: 'd1' } });
    hook.rerender({ deviceId: 'd2' });
    await waitFor(() => expect(hook.result.current.profile?.deviceId).toBe('d2'));
    await act(async () => { pending.resolve({ profile: { ...profile(), mapId: null, deviceId: 'd1' } }); await pending.promise; });
    expect(hook.result.current.profile?.deviceId).toBe('d2');
  });
  it('loads, saves and observes by device scope without a map or target selection', async () => {
    const deviceProfile = { ...profile(), mapId: null, deviceId: 'd1' };
    rpc.load.mockResolvedValue({ profile: deviceProfile });
    rpc.observe.mockResolvedValue({ ...observation(), mapId: null, deviceId: 'd1', profileRevision: 2 });
    const { result } = renderHook(() => usePerception({ mapId: null, deviceId: 'd1', connected: true, scope: 'device' }));
    await waitFor(() => expect(result.current.profile).toEqual(deviceProfile));
    expect(rpc.load).toHaveBeenCalledWith({ deviceId: 'd1' });
    act(() => result.current.renameTarget('t1', '箭头'));
    await act(async () => { await result.current.prepareAndDetect(); });
    expect(rpc.save).toHaveBeenCalledWith({ deviceId: 'd1' }, 1, expect.objectContaining({ mapId: null }));
    expect(rpc.observe).toHaveBeenCalledWith({ deviceId: 'd1' }, { deviceId: 'd1' });
    expect(result.current.observation?.deviceId).toBe('d1');
    expect(result.current.error).toBeNull();
  });
});

describe('single arrow reference', () => {
  it('saves the completed reference before one-shot observation with the accepted CAS revision', async () => {
    const { result } = await setup();
    await act(async () => { await result.current.beginArrowReference(); });
    const pending = deferred<{ profile: PerceptionProfile }>(); rpc.save.mockReturnValueOnce(pending.promise);
    rpc.observe.mockResolvedValueOnce({ ...observation(), profileRevision: 2 });
    let completion!: Promise<boolean>;
    act(() => { completion = result.current.completeAndTestArrowReference('t1', profile().targets[0]!.samples[0]!); });
    expect(rpc.observe).not.toHaveBeenCalled();
    await act(async () => { pending.resolve({ profile: { ...profile(), revision: 2 } }); expect(await completion).toBe(true); });
    expect(rpc.observe).toHaveBeenCalledExactlyOnceWith('m1', { deviceId: 'd1' });
    expect(result.current.observation?.profileRevision).toBe(2);
  });
  it('does not observe or lose the reference after completion save failure', async () => {
    const { result } = await setup();
    await act(async () => { await result.current.beginArrowReference(); });
    rpc.save.mockRejectedValueOnce(new Error('CAS失败'));
    await act(async () => { expect(await result.current.completeAndTestArrowReference('t1', profile().targets[0]!.samples[0]!)).toBe(false); });
    expect(result.current.dirty).toBe(true); expect(result.current.error).toBe('CAS失败'); expect(rpc.observe).not.toHaveBeenCalled();
  });
  it.each(['cancel', 'edit', 'device'] as const)('does not observe stale completed reference after %s during CAS', async reason => {
    const { result, rerender } = await setup();
    await act(async () => { await result.current.beginArrowReference(); });
    const pending = deferred<{ profile: PerceptionProfile }>(); rpc.save.mockReturnValueOnce(pending.promise);
    let completion!: Promise<boolean>;
    act(() => { completion = result.current.completeAndTestArrowReference('t1', profile().targets[0]!.samples[0]!); });
    if (reason === 'cancel') act(() => result.current.cancelLive());
    if (reason === 'edit') act(() => result.current.renameTarget('t1', '新箭头'));
    if (reason === 'device') rerender({ ...options, deviceId: 'd2' });
    await act(async () => { pending.resolve({ profile: { ...profile(), revision: 2 } }); expect(await completion).toBe(false); });
    expect(rpc.observe).not.toHaveBeenCalled();
  });
  it('captures immediately after ROI selection and CAS saves only the completed reference', async () => {
    const { result } = await setup();
    await act(async () => { await result.current.setRoiAndCapture([0.1, 0.2, 0.3, 0.4]); });
    expect(rpc.capture).toHaveBeenCalledWith('d1', [0.1, 0.2, 0.3, 0.4]);
    expect(result.current.editingFrame?.image).toBe('frozen'); expect(rpc.save).not.toHaveBeenCalled();
    const draft = profile().targets[0]!.samples[0]!;
    await act(async () => { expect(await result.current.completeArrowReference('t1', draft)).toBe(true); });
    expect(rpc.save).toHaveBeenCalledWith('m1', 1, expect.objectContaining({ roi: [0.1, 0.2, 0.3, 0.4] }));
    expect(result.current.dirty).toBe(false); expect(result.current.editingFrame).toBeNull();
  });
  it('keeps a failed completed reference dirty and allows explicit save retry', async () => {
    const { result } = await setup();
    await act(async () => { await result.current.beginArrowReference(); });
    rpc.save.mockRejectedValueOnce(new Error('CAS冲突'));
    await act(async () => { expect(await result.current.completeArrowReference('t1', profile().targets[0]!.samples[0]!)).toBe(false); });
    expect(result.current.error).toBe('CAS冲突'); expect(result.current.dirty).toBe(true);
    expect(result.current.profile?.targets[0]?.samples).toHaveLength(1);
    await act(async () => { expect(await result.current.save()).toBe(true); });
    expect(result.current.dirty).toBe(false);
  });
  it('serializes capture and ignores cancelled or disconnected late frames', async () => {
    const late = deferred<{ image: string; width: number; height: number }>();
    rpc.capture.mockReturnValueOnce(late.promise);
    const { result, rerender } = await setup();
    let first!: Promise<unknown>;
    act(() => { first = result.current.setRoiAndCapture([0, 0, 0.2, 0.2]); });
    expect(result.current.capturing).toBe(true);
    await act(async () => { expect(await result.current.beginArrowReference()).toBeNull(); });
    expect(rpc.capture).toHaveBeenCalledTimes(1);
    act(() => result.current.cancelAnnotation());
    rerender({ ...options, connected: false });
    await act(async () => { late.resolve({ image: 'late', width: 200, height: 100 }); await first; });
    expect(result.current.editingFrame).toBeNull(); expect(result.current.capturing).toBe(false); expect(rpc.save).not.toHaveBeenCalled();
  });
  it('rejects an old frame submission after recapture and returns false across device changes during save', async () => {
    const { result, rerender } = await setup();
    await act(async () => { await result.current.beginArrowReference(); });
    rpc.capture.mockResolvedValueOnce({ image: 'new-frame', width: 200, height: 100 });
    await act(async () => { await result.current.beginArrowReference(); });
    await act(async () => { expect(await result.current.completeArrowReference('t1', profile().targets[0]!.samples[0]!)).toBe(false); });
    expect(rpc.save).not.toHaveBeenCalled();
    const pending = deferred<{ profile: PerceptionProfile }>(); rpc.save.mockReturnValueOnce(pending.promise);
    let saving!: Promise<boolean>;
    act(() => { saving = result.current.completeArrowReference('t1', { ...profile().targets[0]!.samples[0]!, image: 'new-frame' }); });
    rerender({ ...options, deviceId: 'd2' });
    await act(async () => { pending.resolve({ profile: { ...profile(), revision: 2 } }); expect(await saving).toBe(false); });
    expect(result.current.editingFrame).toBeNull();
  });
  it('creates and activates an internal arrow before freezing an empty profile', async () => {
    rpc.load.mockResolvedValueOnce({ profile: { ...profile(), activeTargetId: null, targets: [] } });
    const { result } = await setup();
    await act(async () => { const frame = await result.current.beginArrowReference(); expect(frame?.targetId).toBeTruthy(); });
    expect(result.current.profile?.targets).toHaveLength(1);
    expect(result.current.profile?.targets[0]?.name).toBe('箭头');
    expect(result.current.editingFrame?.targetId).toBe(result.current.profile?.activeTargetId);
    expect(result.current.dirty).toBe(true);
    expect(rpc.save).not.toHaveBeenCalled();
  });
  it('uses the unique populated legacy target without deleting other targets', async () => {
    rpc.load.mockResolvedValueOnce({ profile: { ...profile(), activeTargetId: null, targets: [...profile().targets, { id: 'empty', name: '旧目标', samples: [] }] } });
    const { result } = await setup();
    await act(async () => { expect((await result.current.beginArrowReference())?.targetId).toBe('t1'); });
    expect(result.current.profile?.targets).toHaveLength(2);
  });
  it('creates an explicit new reference rather than guessing among multiple legacy targets', async () => {
    rpc.load.mockResolvedValueOnce({ profile: { ...profile(), activeTargetId: null, targets: [...profile().targets, { ...profile().targets[0]!, id: 'other' }] } });
    const { result } = await setup();
    await act(async () => { await result.current.beginArrowReference(); });
    expect(result.current.profile?.targets).toHaveLength(3);
    expect(result.current.profile?.activeTargetId).not.toBe('t1');
    expect(result.current.profile?.activeTargetId).not.toBe('other');
  });
  it('replaces only the reference arrow and invalidates it when ROI changes', async () => {
    const extra = { id: 'other', name: '保留', samples: profile().targets[0]!.samples };
    rpc.load.mockResolvedValueOnce({ profile: { ...profile(), targets: [...profile().targets, extra] } });
    const { result } = await setup();
    const draft = { ...profile().targets[0]!.samples[0]!, image: 'new-reference' };
    act(() => result.current.replaceArrowReference('t1', draft));
    expect(result.current.profile?.targets[0]?.samples).toHaveLength(1);
    expect(result.current.profile?.targets[0]?.samples[0]?.image).toBe('new-reference');
    expect(result.current.profile?.targets[1]).toEqual(extra);
    await act(async () => { await result.current.save(); });
    act(() => result.current.setRoi([0.1, 0.1, 0.2, 0.2]));
    expect(result.current.profile?.targets[0]?.samples).toEqual([]);
    expect(result.current.profile?.targets[1]).toEqual(extra);
    await act(async () => { await result.current.save(); await result.current.detect(); });
    expect(rpc.observe).not.toHaveBeenCalled();
  });
});

describe('perception revisions and target management', () => {
  it('retains the complete previous observation while the next detection is pending', async () => {
    const { result } = await setup();
    const candidate = { sampleId: 's1', score: 0.95, center: [0.5, 0.5] as const, tip: [0.8, 0.5] as const, angle: 90, bbox: [0.2, 0.2, 0.6, 0.6] as const };
    const previous = { ...observation(), candidates: [candidate], selected: candidate };
    rpc.observe.mockResolvedValueOnce(previous);
    await act(async () => { await result.current.detect(); });
    const pending = deferred<PerceptionObservation>();
    rpc.observe.mockReturnValueOnce(pending.promise);
    let detection!: Promise<void>;
    act(() => { detection = result.current.detect(); });
    expect(result.current.observing).toBe(true);
    expect(result.current.observation).toEqual(previous);
    const lost = { ...observation(), image: 'next-frame', status: 'not_found' as const, candidates: [], selected: null };
    await act(async () => { pending.resolve(lost); await detection; });
    expect(result.current.observation).toEqual(lost);
    expect(result.current.observing).toBe(false);
  });
  it('keeps failed changes dirty, blocks observation until explicit successful retry', async () => {
    const { result } = await setup();
    act(() => result.current.renameTarget('t1', '角色'));
    rpc.save.mockRejectedValueOnce(new Error('CAS冲突'));
    await act(async () => { expect(await result.current.save()).toBe(false); await result.current.detect(); });
    expect(result.current.dirty).toBe(true);
    expect(result.current.error).toBe('CAS冲突');
    expect(rpc.observe).not.toHaveBeenCalled();
    await act(async () => { expect(await result.current.save()).toBe(true); });
    expect(result.current.profile?.revision).toBe(2);
    expect(result.current.dirty).toBe(false);
    expect(rpc.save).toHaveBeenLastCalledWith('m1', 1, expect.objectContaining({ targets: [expect.objectContaining({ name: '角色' })] }));
  });
  it('preserves edits during save with the returned CAS revision', async () => {
    const { result } = await setup();
    const pending = deferred<{ profile: PerceptionProfile }>();
    rpc.save.mockReturnValueOnce(pending.promise);
    act(() => result.current.renameTarget('t1', '保存中名称'));
    let save!: Promise<boolean>;
    act(() => { save = result.current.save(); });
    act(() => result.current.renameTarget('t1', '较新名称'));
    await act(async () => { pending.resolve({ profile: { ...profile(), revision: 2 } }); expect(await save).toBe(false); });
    expect(result.current.profile?.targets[0]?.name).toBe('较新名称');
    expect(result.current.profile?.revision).toBe(2);
    expect(result.current.dirty).toBe(true);
    await act(async () => { await result.current.save(); });
    expect(rpc.save).toHaveBeenLastCalledWith('m1', 2, expect.anything());
  });
  it('requires clearing samples before target deletion and never selects another target', async () => {
    const { result } = await setup();
    act(() => { result.current.createTarget('备用'); expect(result.current.removeTarget('t1')).toBe(false); });
    act(() => result.current.removeSample('t1', 's1'));
    act(() => { expect(result.current.removeTarget('t1')).toBe(true); });
    expect(result.current.profile?.activeTargetId).toBeNull();
    expect(result.current.profile?.targets).toHaveLength(1);
  });
});

describe('prepared detection and live stream', () => {
  it.each([false, true])('awaits CAS before starting prepared live=%s using the saved revision', async live => {
    const { result } = await setup();
    act(() => result.current.renameTarget('t1', '新参考'));
    const pending = deferred<{ profile: PerceptionProfile }>(); rpc.save.mockReturnValueOnce(pending.promise);
    rpc.observe.mockResolvedValue({ ...observation(), profileRevision: 2 });
    let request!: Promise<void>;
    act(() => { request = live ? result.current.prepareAndToggleLive() : result.current.prepareAndDetect(); });
    expect(rpc.observe).not.toHaveBeenCalled(); expect(result.current.live).toBe(false);
    await act(async () => { pending.resolve({ profile: { ...result.current.profile!, revision: 2 } }); await request; });
    expect(rpc.observe).toHaveBeenCalledOnce();
    expect(result.current.dirty).toBe(false); expect(result.current.live).toBe(live);
    expect(result.current.observation?.profileRevision).toBe(2);
  });
  it.each([false, true])('never observes after prepared save failure live=%s', async live => {
    const { result } = await setup(); act(() => result.current.renameTarget('t1', '新参考'));
    rpc.save.mockRejectedValueOnce(new Error('CAS冲突'));
    await act(async () => { await (live ? result.current.prepareAndToggleLive() : result.current.prepareAndDetect()); });
    expect(rpc.observe).not.toHaveBeenCalled(); expect(result.current.live).toBe(false); expect(result.current.dirty).toBe(true);
  });
  it.each(['map', 'device', 'edit', 'cancel'] as const)('cancels save-to-live intent on %s changes', async change => {
    const { result, rerender } = await setup(); act(() => result.current.renameTarget('t1', '新参考'));
    const saved = { ...result.current.profile!, revision: 2 };
    const pending = deferred<{ profile: PerceptionProfile }>(); rpc.save.mockReturnValueOnce(pending.promise);
    let request!: Promise<void>; act(() => { request = result.current.prepareAndToggleLive(); });
    if (change === 'map') rerender({ ...options, mapId: 'm2' });
    else if (change === 'device') rerender({ ...options, deviceId: 'd2' });
    else act(() => { if (change === 'edit') result.current.renameTarget('t1', '后续编辑'); else result.current.cancelLive(); });
    await act(async () => { pending.resolve({ profile: saved }); await request; });
    expect(rpc.observe).not.toHaveBeenCalled(); expect(result.current.live).toBe(false);
  });
  it.each(['roi', 'sample', 'target'] as const)('guards direct live and prepared actions with missing %s', async missing => {
    const incomplete = profile();
    rpc.load.mockResolvedValueOnce({ profile: { ...incomplete, ...(missing === 'roi' ? { roi: null } : missing === 'sample' ? { targets: [{ ...incomplete.targets[0]!, samples: [] }] } : { activeTargetId: null }) } });
    const { result } = await setup();
    act(() => result.current.toggleLive());
    await act(async () => { await result.current.prepareAndToggleLive(); await result.current.prepareAndDetect(); });
    expect(result.current.live).toBe(false); expect(rpc.observe).not.toHaveBeenCalled(); expect(rpc.save).not.toHaveBeenCalled();
  });
  it('polls serially every 500ms through not_found and rejects pending results after stop', async () => {
    const { result } = await setup(); vi.useFakeTimers();
    try {
      const pending = deferred<PerceptionObservation>(); rpc.observe.mockReturnValueOnce(pending.promise);
      act(() => result.current.toggleLive());
      expect(rpc.observe).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
      expect(rpc.observe).toHaveBeenCalledTimes(1);
      await act(async () => { pending.resolve(observation()); await pending.promise; });
      rpc.observe.mockResolvedValueOnce({ ...observation(), status: 'not_found', image: 'lost' });
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(result.current.observation?.status).toBe('not_found'); expect(result.current.live).toBe(true);
      rpc.observe.mockResolvedValueOnce({ ...observation(), image: 'found-again' });
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(result.current.observation?.image).toBe('found-again'); expect(rpc.observe).toHaveBeenCalledTimes(3);
      const late = deferred<PerceptionObservation>(); rpc.observe.mockReturnValueOnce(late.promise);
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      act(() => result.current.cancelLive());
      await act(async () => { late.resolve({ ...observation(), image: 'late' }); await late.promise; await vi.advanceTimersByTimeAsync(1500); });
      expect(rpc.observe).toHaveBeenCalledTimes(4); expect(result.current.live).toBe(false); expect(result.current.observation?.image).toBe('found-again');
    } finally { vi.useRealTimers(); }
  });
});
describe('perception frame lifetimes', () => {
  it('keeps unsaved map data across device and connectivity changes', async () => {
    const { result, rerender } = await setup();
    act(() => result.current.renameTarget('t1', '未保存名称'));
    rerender({ ...options, deviceId: 'd2', connected: false });
    expect(result.current.profile?.targets[0]?.name).toBe('未保存名称');
    expect(result.current.dirty).toBe(true);
    expect(result.current.editingFrame).toBeNull();
    expect(rpc.load).toHaveBeenCalledTimes(1);
  });
  it.each(['load', 'save', 'observe'] as const)('rejects an old %s after A-B-A map switching', async (kind) => {
    const { result, rerender } = await setup();
    const pendingProfile = deferred<{ profile: PerceptionProfile }>();
    const pendingObservation = deferred<PerceptionObservation>();
    let request!: Promise<unknown>;
    if (kind === 'load') {
      rpc.load.mockReturnValueOnce(pendingProfile.promise);
      act(() => { request = result.current.reload(); });
    } else if (kind === 'save') {
      rpc.save.mockReturnValueOnce(pendingProfile.promise);
      act(() => result.current.renameTarget('t1', '旧A'));
      act(() => { request = result.current.save(); });
    } else {
      rpc.observe.mockReturnValueOnce(pendingObservation.promise);
      act(() => { request = result.current.detect(); });
    }
    rerender({ ...options, mapId: 'm2' });
    rerender(options);
    await waitFor(() => expect(result.current.profile?.revision).toBe(1));
    await act(async () => {
      pendingProfile.resolve({ profile: { ...profile(), revision: 99 } });
      pendingObservation.resolve(observation());
      await request;
    });
    expect(result.current.profile?.revision).toBe(1);
    expect(result.current.profile?.targets[0]?.name).toBe('玩家');
    expect(result.current.observation).toBeNull();
    expect(result.current.dirty).toBe(false);
  });
  it.each(['map', 'device', 'disconnect'] as const)('discards observation and annotation capture on %s switch', async (change) => {
    const { result, rerender } = await setup();
    const detect = deferred<PerceptionObservation>(); const capture = deferred<{ image: string; width: number; height: number }>();
    rpc.observe.mockReturnValueOnce(detect.promise); rpc.capture.mockReturnValueOnce(capture.promise);
    let request!: Promise<void>; let annotation!: ReturnType<typeof result.current.beginAnnotation>;
    act(() => { request = result.current.detect(); annotation = result.current.beginAnnotation(); });
    rerender({ ...options, ...(change === 'map' ? { mapId: 'm2' } : change === 'device' ? { deviceId: 'd2' } : { connected: false }) });
    await act(async () => { detect.resolve(observation()); capture.resolve({ image: 'old', width: 20, height: 10 }); await request; expect(await annotation).toBeNull(); });
    expect(result.current.observation).toBeNull(); expect(result.current.editingFrame).toBeNull();
  });
  it('freezes the ROI, rejects oversized frames, and cancels pending live results', async () => {
    const { result } = await setup();
    await act(async () => { await result.current.beginAnnotation(); });
    expect(rpc.capture).toHaveBeenCalledWith('d1', [0, 0, 1, 1]);
    expect(result.current.editingFrame).toEqual({ image: 'frozen', width: 200, height: 100, targetId: 't1' });
    act(() => result.current.cancelAnnotation());
    rpc.capture.mockResolvedValueOnce({ image: 'big', width: 2048, height: 2048 });
    await act(async () => { expect(await result.current.beginAnnotation()).toBeNull(); });
    expect(result.current.error).toContain('标注区域过大');
    const pending = deferred<PerceptionObservation>(); rpc.observe.mockReturnValueOnce(pending.promise);
    act(() => result.current.toggleLive());
    await waitFor(() => expect(rpc.observe).toHaveBeenCalledOnce());
    act(() => result.current.cancelLive());
    await act(async () => { pending.resolve(observation()); await pending.promise; });
    expect(result.current.observation).toBeNull(); expect(result.current.live).toBe(false);
  });
  it('serializes live requests, rejects stale revision, and retains only the failed snapshot', async () => {
    const { result } = await setup();
    const pending = deferred<PerceptionObservation>(); rpc.observe.mockReturnValueOnce(pending.promise);
    act(() => result.current.toggleLive());
    await waitFor(() => expect(rpc.observe).toHaveBeenCalledOnce());
    await act(async () => { await result.current.detect(); });
    expect(rpc.observe).toHaveBeenCalledOnce();
    await act(async () => { pending.resolve(observation()); await pending.promise; });
    act(() => result.current.cancelLive());
    rpc.observe.mockRejectedValueOnce(new Error('离线'));
    await act(async () => { await result.current.detect(); });
    expect(result.current.observation?.image).toBe('observed');
    expect(result.current.observation?.candidates).toEqual([]);
    expect(result.current.error).toBe('离线');
    rpc.observe.mockResolvedValueOnce({ ...observation(), profileRevision: 9 });
    await act(async () => { await result.current.detect(); });
    expect(result.current.error).toBe('检测资料版本已失效');
  });
});
