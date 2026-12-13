import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDepthPreviewLoop, isBusyError, type DepthPreviewFrame, type DepthPreviewSchedule } from './depth-preview-loop';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('depth preview loop', () => {
  it('serializes inference and pulls only the newest frame after completion', async () => {
    let frame: DepthPreviewFrame = { key: 'a', image: 'image-a' };
    const first = deferred<string>();
    const second = deferred<string>();
    let active = 0;
    let maxActive = 0;
    const estimate = vi.fn((image: string) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      return (image === 'image-a' ? first.promise : second.promise).finally(() => { active -= 1; });
    });
    const onResult = vi.fn();
    const onError = vi.fn();
    let clock = 10;
    const loop = createDepthPreviewLoop({ getFrame: () => frame, estimate, onResult, onError, now: () => clock });
    expect(estimate).toHaveBeenCalledExactlyOnceWith('image-a');
    frame = { key: 'b', image: 'image-b' };
    await vi.advanceTimersByTimeAsync(200);
    frame = { key: 'c', image: 'image-c' };
    expect(estimate).toHaveBeenCalledTimes(1);
    clock = 45;
    first.resolve('depth-a');
    await vi.advanceTimersByTimeAsync(0);
    expect(onResult).toHaveBeenCalledWith('depth-a', 35);
    expect(estimate).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(249);
    expect(estimate).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(estimate.mock.calls.map(([image]) => image)).toEqual(['image-a', 'image-c']);
    second.resolve('depth-c');
    await vi.advanceTimersByTimeAsync(500);
    expect(estimate).toHaveBeenCalledTimes(2);
    expect(maxActive).toBe(1);
    expect(onError).not.toHaveBeenCalled();
    loop.stop();
  });

  it('polls missing or unchanged frames every 100ms, including an empty string key', async () => {
    let frame: DepthPreviewFrame | null = null;
    const getFrame = vi.fn(() => frame);
    const estimate = vi.fn(() => Promise.resolve('depth'));
    const loop = createDepthPreviewLoop({ getFrame, estimate, onResult: vi.fn(), onError: vi.fn() });
    expect(getFrame).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(99);
    expect(getFrame).toHaveBeenCalledTimes(1);
    frame = { key: '', image: 'image' };
    await vi.advanceTimersByTimeAsync(1);
    expect(estimate).toHaveBeenCalledExactlyOnceWith('image');
    await vi.advanceTimersByTimeAsync(500);
    expect(estimate).toHaveBeenCalledTimes(1);
    loop.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stop discards pending results and is idempotent', async () => {
    const pending = deferred<string>();
    const getFrame = vi.fn(() => ({ key: 'a', image: 'image' }));
    const onResult = vi.fn();
    const onError = vi.fn();
    const loop = createDepthPreviewLoop({ getFrame, estimate: () => pending.promise, onResult, onError });
    loop.stop();
    loop.stop();
    pending.resolve('depth');
    await vi.advanceTimersByTimeAsync(1000);
    expect(onResult).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(getFrame).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stop cancels a scheduled poll through the injectable scheduler', () => {
    const cancel = vi.fn();
    const schedule: DepthPreviewSchedule = vi.fn(() => cancel);
    const loop = createDepthPreviewLoop({ getFrame: () => null, estimate: vi.fn(), onResult: vi.fn(), onError: vi.fn(), schedule });
    expect(schedule).toHaveBeenCalledWith(expect.any(Function), 100);
    loop.stop();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('reports inference errors once and stops scheduling', async () => {
    const pending = deferred<string>();
    const estimate = vi.fn(() => pending.promise);
    const onError = vi.fn();
    const onResult = vi.fn();
    createDepthPreviewLoop({ getFrame: () => ({ key: 'a', image: 'image' }), estimate, onResult, onError });
    const error = new Error('inference failed');
    pending.reject(error);
    await vi.advanceTimersByTimeAsync(1000);
    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
    expect(onResult).not.toHaveBeenCalled();
    expect(estimate).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('silences an in-flight rejection after stop', async () => {
    const pending = deferred<string>();
    const onError = vi.fn();
    const loop = createDepthPreviewLoop({ getFrame: () => ({ key: 'a', image: 'image' }), estimate: () => pending.promise, onResult: vi.fn(), onError });
    loop.stop();
    pending.reject(new Error('late failure'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(onError).not.toHaveBeenCalled();
  });

  it('drops a frame on a transient error and carries on with the next one instead of stopping', async () => {
    let frame: DepthPreviewFrame = { key: 'a', image: 'image-a' };
    const estimate = vi.fn<(image: string) => Promise<string>>()
      .mockRejectedValueOnce(new Error('分割预览忙，请稍后重试'))
      .mockResolvedValue('mask');
    const onResult = vi.fn();
    const onError = vi.fn();
    const loop = createDepthPreviewLoop({ getFrame: () => frame, estimate, onResult, onError, isTransient: isBusyError });
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).not.toHaveBeenCalled();                  // the busy answer is not an error to the user
    frame = { key: 'b', image: 'image-b' };
    await vi.advanceTimersByTimeAsync(400);
    expect(estimate.mock.calls.map(([image]) => image)).toEqual(['image-a', 'image-b']);
    expect(onResult).toHaveBeenCalledTimes(1);
    loop.stop();
  });

  it('still stops on an error that is not transient, even when a predicate is given', async () => {
    const error = new Error('分割模型不存在');
    const onError = vi.fn();
    createDepthPreviewLoop({ getFrame: () => ({ key: 'a', image: 'image' }), estimate: () => Promise.reject(error), onResult: vi.fn(), onError, isTransient: isBusyError });
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
  });

  it('recognizes the engine busy answers of both workers and nothing else', () => {
    expect(isBusyError(new Error('引擎返回错误: 分割预览忙，请稍后重试'))).toBe(true);
    expect(isBusyError(new Error('深度推理忙，请稍后重试'))).toBe(true);
    expect(isBusyError(new Error('深度进程通信失败'))).toBe(false);
    expect(isBusyError('分割模型不存在')).toBe(false);
  });
});
