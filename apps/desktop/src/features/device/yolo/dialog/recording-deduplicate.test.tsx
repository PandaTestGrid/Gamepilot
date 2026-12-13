import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { RecordingDeduplicateControl } from './RecordingDeduplicateControl';
import { useRecordingDeduplicate } from './use-recording-deduplicate';
import { recordingFindDuplicates } from '@/lib/rpc/recording';
vi.mock('@/lib/rpc/recording', () => ({ recordingFindDuplicates: vi.fn() }));
beforeEach(() => vi.clearAllMocks());
it('滑块范围0到1，使用选中阈值点击去重', () => {
  const run = vi.fn();
  const { rerender } = render(<RecordingDeduplicateControl disabled={false} busy={false} onRun={run} />);
  const slider = screen.getByRole('slider', { name: '重复帧相似度阈值' });
  expect(slider).toHaveAttribute('min', '0');
  expect(slider).toHaveAttribute('max', '1');
  fireEvent.change(slider, { target: { value: '0.92' } });
  fireEvent.click(screen.getByRole('button', { name: '去重' }));
  expect(run).toHaveBeenCalledWith(0.92);
  rerender(<RecordingDeduplicateControl disabled={false} busy onRun={run} />);
  expect(screen.getByRole('button', { name: '去重中…' })).toBeDisabled();
});
it('扫描结果复用已有删帧路径；零重复不删除', async () => {
  const remove = vi.fn().mockResolvedValue(undefined),
    note = vi.fn(),
    error = vi.fn();
  vi.mocked(recordingFindDuplicates)
    .mockResolvedValueOnce({ indices: [2, 3], scanned: 5 })
    .mockResolvedValueOnce({ indices: [], scanned: 3 });
  const { result } = renderHook(() =>
    useRecordingDeduplicate({ deviceId: 'd', recordingId: 'r', blocked: false, remove, note, error }),
  );
  await act(async () => {
    await result.current.run(0.98);
  });
  expect(remove).toHaveBeenCalledWith([2, 3]);
  await act(async () => {
    await result.current.run(1);
  });
  expect(remove).toHaveBeenCalledOnce();
  expect(note).toHaveBeenCalledWith('未发现重复帧');
});
it('切换录像后不对旧扫描结果执行删除', async () => {
  let resolve!: (value: { indices: number[]; scanned: number }) => void;
  vi.mocked(recordingFindDuplicates).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const remove = vi.fn(),
    note = vi.fn(),
    error = vi.fn();
  const { result, rerender } = renderHook(
    ({ id }) =>
      useRecordingDeduplicate({ deviceId: 'd', recordingId: id, blocked: false, remove, note, error }),
    { initialProps: { id: 'r' } },
  );
  let work!: Promise<void>;
  act(() => {
    work = result.current.run(0.98);
  });
  rerender({ id: 'other' });
  await act(async () => {
    resolve({ indices: [2], scanned: 3 });
    await work;
  });
  expect(remove).not.toHaveBeenCalled();
});
