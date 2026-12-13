import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { DatasetPreview } from '@/lib/rpc';
import { useScopePreview } from './use-scope-preview';
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@/lib/rpc', () => ({ datasetPreview: request }));
const base = { sources: [{ workflow: 'a' }, { workflow: 'b' }], classes: [{ label: 'x' }], totalImages: 10, totalBoxes: 20, samples: [] } as unknown as DatasetPreview;
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });
it('all uses global totals, empty selection stays empty without loading all data', () => {
  const { result, rerender } = renderHook(({ sources }) => useScopePreview(base, sources, ['x']), { initialProps: { sources: ['a', 'b'] } });
  expect(result.current.preview?.totalImages).toBe(10);
  rerender({ sources: [] });
  expect(result.current.preview?.totalImages).toBe(0);
  expect(request).not.toHaveBeenCalled();
});
it('stale response cannot replace newer scope; pending/error scope never enables stale data', async () => {
  vi.useFakeTimers();
  let finishOld!: (value: DatasetPreview) => void;
  request.mockImplementationOnce(() => new Promise<DatasetPreview>((resolve) => { finishOld = resolve; }));
  request.mockResolvedValueOnce({ ...base, totalImages: 3 });
  const { result, rerender } = renderHook(({ sources }) => useScopePreview(base, sources, ['x']), { initialProps: { sources: ['a'] } });
  await act(async () => { await vi.advanceTimersByTimeAsync(150); });
  rerender({ sources: ['b'] });
  expect(result.current.loading).toBe(true);
  // 更新中保留上一份范围（界面不闪空），但 loading 期间禁止训练
  expect(result.current.preview?.totalImages).toBe(10);
  await act(async () => { await vi.advanceTimersByTimeAsync(150); });
  expect(result.current.preview?.totalImages).toBe(3);
  await act(async () => { finishOld({ ...base, totalImages: 7 }); await Promise.resolve(); });
  expect(result.current.preview?.totalImages).toBe(3);
});

it('classifier 不复用全局预览：即使全选也带 method / imageSources 重新请求', async () => {
  vi.useFakeTimers();
  const snapshot = { images: ['i'], annotations: [] };
  const imageSources = [{ recordingId: 'rec', frameIndex: 0 }];
  request.mockResolvedValue({ ...base, totalImages: 4, groups: [{ id: 'rec:rec', images: 1, boxes: 4 }], ready: true });
  const { result } = renderHook(() => useScopePreview(base, ['a', 'b'], ['x'], snapshot, imageSources, 'classifier'));
  expect(result.current.loading).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(150); });
  expect(request).toHaveBeenCalledWith({ sources: ['a', 'b'], classes: ['x'], annotationSnapshot: snapshot, imageSources, method: 'classifier' });
  expect(result.current.loading).toBe(false);
  expect(result.current.preview?.groups).toEqual([{ id: 'rec:rec', images: 1, boxes: 4 }]);
});

it('yolo 请求不带 method；没有快照时不带 imageSources', async () => {
  vi.useFakeTimers();
  request.mockResolvedValue({ ...base, totalImages: 1 });
  renderHook(() => useScopePreview(base, ['a'], ['x'], undefined, [{ recordingId: 'r', frameIndex: 0 }]));
  await act(async () => { await vi.advanceTimersByTimeAsync(150); });
  expect(request).toHaveBeenCalledWith({ sources: ['a'], classes: ['x'] });
});

it('切回 yolo 且全选时重新使用全局预览（不再请求）', () => {
  const { result, rerender } = renderHook(({ method }: { method: 'yolo' | 'classifier' }) => useScopePreview(base, ['a', 'b'], ['x'], undefined, undefined, method), { initialProps: { method: 'yolo' as 'yolo' | 'classifier' } });
  expect(result.current.preview).toBe(base);
  rerender({ method: 'classifier' });
  expect(result.current.loading).toBe(true);
  rerender({ method: 'yolo' });
  expect(result.current.preview).toBe(base);
  expect(result.current.loading).toBe(false);
});