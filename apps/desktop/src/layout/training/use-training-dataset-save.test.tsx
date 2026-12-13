import { StrictMode, type ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useTrainingDatasetSave } from './use-training-dataset-save';
import type { ExampleMark } from '@/features/device/yolo/dialog/types';
const { save } = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock('@/lib/rpc/training-datasets', () => ({ saveTrainingDataset: save }));
const marks: ExampleMark[] = [{ id: 'a', sample: false, enabled: true, label: '目标', rect: [0, 0, 1, 1], image: 'image', width: 10, height: 10, color: '#fff' }];
const recordings = [{ id: 'take-1', recordingId: 'recording-1', label: '录制 1', indices: [0, 5, 10], createdAt: 123, fps: 6 }];
it('persists unannotated recordings on autosave and flush, and explicitly saves removal', async () => {
  vi.useFakeTimers(); save.mockResolvedValue({ recordingsSaved: true });
  const { result } = renderHook(() => useTrainingDatasetSave('dataset-id', 'device-id'));
  act(() => result.current.changed([], recordings));
  await act(async () => { await vi.advanceTimersByTimeAsync(600); });
  expect(save).toHaveBeenLastCalledWith('dataset-id', { images: [], annotations: [] }, [], { deviceId: 'device-id', recordings });
  await act(async () => { await result.current.flush(); });
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenLastCalledWith('dataset-id', { images: [], annotations: [] }, [], { deviceId: 'device-id', recordings });
  act(() => result.current.changed([], []));
  await act(async () => { await result.current.flush(); });
  expect(save).toHaveBeenLastCalledWith('dataset-id', { images: [], annotations: [] }, [], { deviceId: 'device-id', recordings: [] });
});
it('rejects old engines that silently ignore recording persistence instead of showing saved', async () => {
  save.mockResolvedValue({ images: 0, boxes: 0 });
  const { result } = renderHook(() => useTrainingDatasetSave('dataset-id', 'device-id'));
  await act(async () => { await expect(result.current.save([], recordings)).rejects.toThrow('引擎未确认录像已保存'); });
  expect(result.current.state).toContain('保存失败');
  expect(result.current.state).not.toBe('已保存');
});
it('survives StrictMode subscription replay and leaves clean hydration untouched', async () => {
  vi.useFakeTimers(); save.mockResolvedValue({ recordingsSaved: true });
  const wrapper = ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>;
  const { result } = renderHook(() => useTrainingDatasetSave('dataset-id', 'device-id', { marks, recordings }), { wrapper });
  act(() => result.current.changed(marks.map((mark) => ({ ...mark })), recordings.map((take) => ({ ...take, indices: [...take.indices] }))));
  await act(async () => { await vi.advanceTimersByTimeAsync(600); await result.current.flush(); });
  expect(save).not.toHaveBeenCalled();
  await act(async () => { await result.current.save([]); });
  expect(save).toHaveBeenCalledTimes(1);
});
it('unmount cancels the debounce and emits no later render from an in-flight completion', async () => {
  vi.useFakeTimers();
  let resolve!: (value: object) => void;
  save.mockReturnValue(new Promise<object>((yes) => { resolve = yes; }));
  const renders = vi.fn();
  const { result, unmount } = renderHook(() => { renders(); return useTrainingDatasetSave('dataset-id'); });
  act(() => result.current.changed(marks));
  await act(async () => { await vi.advanceTimersByTimeAsync(600); });
  act(() => result.current.changed([]));
  unmount();
  const renderCount = renders.mock.calls.length;
  await act(async () => { resolve({}); await vi.advanceTimersByTimeAsync(120_000); });
  expect(renders).toHaveBeenCalledTimes(renderCount);
  expect(save).toHaveBeenCalledTimes(1);
});
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });
it('autosave uses dataset id and pooled annotation payload without workflow identity', async () => {
  vi.useFakeTimers(); save.mockResolvedValue({});
  const { result } = renderHook(() => useTrainingDatasetSave('dataset-id'));
  act(() => result.current.changed(marks));
  await act(async () => { await vi.advanceTimersByTimeAsync(600); });
  expect(save).toHaveBeenCalledWith(
    'dataset-id',
    { images: ['image'], annotations: [{ imageId: 0, label: '目标', rect: [0, 0, 1, 1], width: 10, height: 10 }] },
    [null],
  );
  expect(result.current.state).toBe('已保存');
});
it('flush saves explicit empty state and rejects failures so close cannot lose edits', async () => {
  vi.useFakeTimers(); save.mockRejectedValue(new Error('disk full'));
  const { result } = renderHook(() => useTrainingDatasetSave('dataset-id'));
  act(() => result.current.changed([]));
  await act(async () => { await expect(result.current.flush()).rejects.toThrow('disk full'); });
  expect(save).toHaveBeenCalledWith('dataset-id', { images: [], annotations: [] }, []);
  expect(result.current.state).toContain('保存失败');
});
