import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSessionStore } from '@/stores/session.store';
import { useSegmentationPreview, type SegmentationConfig } from './use-segmentation-preview';
const api = vi.hoisted(() => ({ estimate: vi.fn(), release: vi.fn(), frame: vi.fn() }));
vi.mock('@/lib/rpc/segmentation', () => ({ segmentationEstimate: api.estimate, segmentationRelease: api.release }));
vi.mock('../depth/depth-preview-frame', () => ({ depthPreviewFrame: api.frame }));
const config: SegmentationConfig = { mode: 'semantic', conf: .25, textPrompts: [], examples: [] };
const frame = { imageUrl: 'blob:live', index: 1, ts: 1, resolution: [100, 50] as [number, number], node: null, pending: null, tick: 1, fps: 30, captureMs: 1, detections: [] };
beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks();
  useSessionStore.setState({ ready: { d: true, e: true }, frames: { d: frame, e: frame } });
  api.frame.mockResolvedValue('frozen');
  api.release.mockResolvedValue({ released: true });
});
afterEach(() => vi.useRealTimers());
it('serializes latest-frame requests and never enqueues intermediate frames', async () => {
  let finish: (value: unknown) => void = () => {};
  api.estimate.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  api.estimate.mockResolvedValue({ targetId: 'd', width: 100, height: 50, maskImage: 'mask', ms: 1 });
  const hook = renderHook(() => useSegmentationPreview('d', true, config));
  await act(async () => { hook.result.current.toggle(); await Promise.resolve(); });
  expect(api.estimate).toHaveBeenCalledOnce();
  await act(async () => {
    useSessionStore.setState({ frames: { d: { ...frame, index: 2 } } });
    await vi.advanceTimersByTimeAsync(1000);
    useSessionStore.setState({ frames: { d: { ...frame, index: 3 } } });
  });
  expect(api.estimate).toHaveBeenCalledOnce();
  await act(async () => { finish({ targetId: 'd', width: 100, height: 50, maskImage: 'mask', ms: 1 }); await Promise.resolve(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  expect(api.estimate).toHaveBeenCalledTimes(2);
  hook.unmount();
  await act(async () => {});
});
it('device switch rejects old snapshots and requires a new explicit start', async () => {
  let finish: (value: unknown) => void = () => {};
  api.estimate.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const hook = renderHook(({ deviceId }) => useSegmentationPreview(deviceId, true, config), { initialProps: { deviceId: 'd' } });
  await act(async () => { hook.result.current.toggle(); await Promise.resolve(); });
  hook.rerender({ deviceId: 'e' });
  await act(async () => { finish({ targetId: 'd', width: 100, height: 50, maskImage: 'old', ms: 1 }); await Promise.resolve(); });
  expect(hook.result.current.snapshot).toBeNull();
  expect(hook.result.current.running).toBe(false);
  expect(api.estimate).toHaveBeenCalledOnce();
  expect(api.release).toHaveBeenCalledOnce();
  hook.unmount();
});
it('a busy worker neither stops the preview nor shows an error; the next frame is segmented', async () => {
  api.estimate.mockRejectedValueOnce(new Error('引擎返回错误: 分割预览忙，请稍后重试'));
  api.estimate.mockResolvedValue({ targetId: 'd', width: 100, height: 50, maskImage: 'mask', ms: 1 });
  const hook = renderHook(() => useSegmentationPreview('d', true, config));
  await act(async () => { hook.result.current.toggle(); await Promise.resolve(); });
  expect(hook.result.current.running).toBe(true);
  expect(hook.result.current.error).toBeNull();
  await act(async () => {
    useSessionStore.setState({ frames: { d: { ...frame, index: 2 } } });
    await vi.advanceTimersByTimeAsync(600);
  });
  expect(hook.result.current.running).toBe(true);
  expect(hook.result.current.snapshot).not.toBeNull();
  expect(api.estimate.mock.calls.length).toBeGreaterThanOrEqual(2);
  hook.unmount();
  await act(async () => {});
});
it('any other segmentation error still stops the preview and says why', async () => {
  api.estimate.mockRejectedValue(new Error('分割模型不存在'));
  const hook = renderHook(() => useSegmentationPreview('d', true, config));
  await act(async () => { hook.result.current.toggle(); await Promise.resolve(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(hook.result.current.running).toBe(false);
  expect(hook.result.current.error).toContain('分割模型不存在');
  hook.unmount();
  await act(async () => {});
});
