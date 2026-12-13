import { afterEach, expect, it, vi } from 'vitest';
import { DATASET_SAVE_TIMEOUT_MS, TrainingDatasetSaveController } from './training-dataset-save-controller';
import type { ExampleMark } from '@/features/device/yolo/dialog/types';

function marks(label: string): ExampleMark[] {
  return [{ id: 'a', sample: false, enabled: true, label, rect: [0, 0, 1, 1], image: 'image', width: 10, height: 10, color: '#fff' }];
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const tick = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
afterEach(() => { vi.useRealTimers(); });

it('coalesces A blocked, B, C to A,C and every flush waits for the latest revision', async () => {
  const a = deferred<object>();
  const c = deferred<object>();
  const write = vi.fn().mockReturnValueOnce(a.promise).mockReturnValueOnce(c.promise);
  const controller = new TrainingDatasetSaveController({ write });
  const first = controller.save(marks('A'));
  await tick();
  const second = controller.save(marks('B'));
  const third = controller.save(marks('C'));
  const flush = controller.flush();
  expect(second).toBe(first);
  expect(third).toBe(first);
  expect(flush).toBe(first);
  expect(write).toHaveBeenCalledTimes(1);
  a.resolve({}); await tick();
  expect(write).toHaveBeenCalledTimes(2);
  expect(write.mock.calls[1]?.[0]).toMatchObject({ annotationSnapshot: { annotations: [{ label: 'C' }] } });
  let done = false;
  void flush.then(() => { done = true; });
  await tick(); expect(done).toBe(false);
  c.resolve({});
  await Promise.all([first, second, third, flush]);
  await controller.flush();
  expect(write).toHaveBeenCalledTimes(2);
});

it('deduplicates cloned notifications, ignoring mark-only display fields but detecting persisted edits', async () => {
  vi.useFakeTimers();
  const write = vi.fn().mockResolvedValue({});
  const controller = new TrainingDatasetSaveController({ write });
  await controller.save(marks('A'));
  controller.changed(marks(' A ').map((mark) => ({ ...mark, id: 'other', color: 'red', rect: [...mark.rect] })));
  await vi.advanceTimersByTimeAsync(600);
  await controller.flush();
  expect(write).toHaveBeenCalledTimes(1);
  controller.changed(marks('A').map((mark) => ({ ...mark, image: 'different' })));
  await controller.flush();
  expect(write).toHaveBeenCalledTimes(2);
});

it('captures recordings-only changes including all persisted metadata and removal []', async () => {
  const write = vi.fn().mockResolvedValue({ recordingsSaved: true });
  const controller = new TrainingDatasetSaveController({ deviceId: 'device', write });
  const take = { id: 'take', recordingId: 'recording', label: 'label', indices: [1], createdAt: 1, fps: 6 };
  await controller.save([], [take]);
  await controller.save([], [{ ...take, indices: [1] }]);
  expect(write).toHaveBeenCalledTimes(1);
  for (const edit of [{ label: 'new' }, { indices: [2] }, { fps: 12 }, { recordingId: 'new' }, { createdAt: 2 }, { id: 'new' }]) {
    await controller.save([], [{ ...take, ...edit }]);
  }
  await controller.save([], []);
  expect(write).toHaveBeenCalledTimes(8);
  expect(write.mock.lastCall?.[1]).toEqual([]);
  await controller.flush();
  expect(write).toHaveBeenCalledTimes(8);
});

it('holds the transport lock after timeout and reconciles late success without falsely saving newer edits', async () => {
  vi.useFakeTimers();
  const a = deferred<object>();
  const c = deferred<object>();
  const write = vi.fn().mockReturnValueOnce(a.promise).mockReturnValueOnce(c.promise);
  const state = vi.fn();
  const controller = new TrainingDatasetSaveController({ write });
  controller.subscribe(state);
  const saving = controller.save(marks('A'));
  const rejected = expect(saving).rejects.toThrow('保存超时');
  await vi.advanceTimersByTimeAsync(DATASET_SAVE_TIMEOUT_MS);
  await rejected;
  expect(state.mock.lastCall?.[0]).toContain('结果尚未确认');
  controller.changed(marks('B'));
  await expect(controller.flush()).rejects.toThrow('备份');
  await vi.advanceTimersByTimeAsync(600);
  expect(write).toHaveBeenCalledTimes(1);
  a.resolve({}); await tick();
  expect(write).toHaveBeenCalledTimes(2);
  expect(state.mock.lastCall?.[0]).toBe('保存中…');
  const flush = controller.flush();
  c.resolve({}); await flush;
  expect(state.mock.lastCall?.[0]).toBe('已保存');
});

it('late matching success reconciles timeout and clean flush never repeats the RPC', async () => {
  vi.useFakeTimers();
  const pending = deferred<object>();
  const write = vi.fn().mockReturnValue(pending.promise);
  const state = vi.fn();
  const controller = new TrainingDatasetSaveController({ write });
  controller.subscribe(state);
  const saving = controller.save(marks('A'));
  const rejected = expect(saving).rejects.toThrow('保存超时');
  await vi.advanceTimersByTimeAsync(DATASET_SAVE_TIMEOUT_MS); await rejected;
  pending.resolve({}); await tick();
  expect(state.mock.lastCall?.[0]).toBe('已保存');
  await controller.flush(); expect(write).toHaveBeenCalledTimes(1);
});

it('does not spin on failure or retry cloned notifications; explicit flush retries', async () => {
  vi.useFakeTimers();
  const write = vi.fn().mockRejectedValueOnce(new Error('disk full')).mockResolvedValue({});
  const controller = new TrainingDatasetSaveController({ write });
  await expect(controller.save(marks('A'))).rejects.toThrow('disk full');
  controller.changed(marks('A'));
  await vi.advanceTimersByTimeAsync(DATASET_SAVE_TIMEOUT_MS * 2);
  expect(write).toHaveBeenCalledTimes(1);
  await controller.flush(); expect(write).toHaveBeenCalledTimes(2);
});

it('does not show stale failure or stale success while newer revision is pending', async () => {
  vi.useFakeTimers();
  const old = deferred<object>();
  const write = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue({});
  const state = vi.fn();
  const controller = new TrainingDatasetSaveController({ write });
  controller.subscribe(state);
  const first = controller.save(marks('A'));
  await tick(); controller.changed(marks('B'));
  old.reject(new Error('old failure')); await tick();
  expect(state.mock.lastCall?.[0]).toBe('待保存');
  await vi.advanceTimersByTimeAsync(600); await first;
  expect(state.mock.lastCall?.[0]).toBe('已保存');
});

it('settles waiting flush when an unsent edit is reverted to the acknowledged revision', async () => {
  vi.useFakeTimers();
  const old = deferred<object>();
  const write = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue({});
  const controller = new TrainingDatasetSaveController({ write });
  const waiting = controller.save(marks('A'));
  await tick();
  controller.changed(marks('B'));
  old.resolve({}); await tick();
  controller.changed(marks('A'));
  await waiting;
  await vi.advanceTimersByTimeAsync(600);
  expect(write).toHaveBeenCalledTimes(1);
});

it('requires recordingsSaved acknowledgement including explicit []', async () => {
  const write = vi.fn().mockResolvedValue({});
  const controller = new TrainingDatasetSaveController({ deviceId: 'device', write });
  await expect(controller.save([], [])).rejects.toThrow('引擎未确认录像已保存');
});

it('treats rejected transport timeouts as uncertain commits and blocks subsequent writes', async () => {
  vi.useFakeTimers();
  const write = vi.fn().mockRejectedValue(new Error('RPC timeout'));
  const controller = new TrainingDatasetSaveController({ write });
  await expect(controller.save(marks('A'))).rejects.toThrow('结果尚未确认');
  controller.changed(marks('B'));
  await vi.advanceTimersByTimeAsync(120_000);
  await expect(controller.flush()).rejects.toThrow('保存超时');
  expect(write).toHaveBeenCalledTimes(1);
});

it('seeds a clean initial revision without writing on cloned hydration notifications', async () => {
  vi.useFakeTimers();
  const write = vi.fn().mockResolvedValue({ recordingsSaved: true });
  const controller = new TrainingDatasetSaveController({ write, deviceId: 'device', initial: { marks: marks('A'), recordings: [] } });
  controller.changed(marks('A'), []);
  await vi.advanceTimersByTimeAsync(600);
  await controller.flush();
  expect(write).not.toHaveBeenCalled();
  await controller.save(marks('B'), []);
  expect(write).toHaveBeenCalledTimes(1);
});

it('disposal stops all state notifications and cancels queued writes', async () => {
  vi.useFakeTimers();
  const pending = deferred<object>();
  const write = vi.fn().mockReturnValue(pending.promise);
  const state = vi.fn();
  const controller = new TrainingDatasetSaveController({ write });
  controller.subscribe(state);
  const saving = controller.save(marks('A'));
  const rejected = expect(saving).rejects.toThrow('已关闭');
  await tick(); controller.changed(marks('B'));
  controller.dispose(); await rejected;
  state.mockClear(); pending.resolve({});
  await vi.advanceTimersByTimeAsync(DATASET_SAVE_TIMEOUT_MS * 2);
  expect(state).not.toHaveBeenCalled(); expect(write).toHaveBeenCalledTimes(1);
});

it('settles an earlier save waiter when the editor returns to the saved revision', async () => {
  vi.useFakeTimers();
  const first = deferred<object>();
  const write = vi.fn().mockReturnValueOnce(first.promise);
  const controller = new TrainingDatasetSaveController({ write });
  const saving = controller.save(marks('A'));
  await tick(); controller.changed(marks('C'));
  first.resolve({}); await tick();
  await controller.save(marks('A'));
  await expect(saving).resolves.toBeUndefined();
  expect(write).toHaveBeenCalledTimes(1);
});
