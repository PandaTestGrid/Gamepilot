/** 镜头拖动：pointer 9 分配和真实 swiper 生命周期。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cameraLook, cameraPointerFree, createCameraSwiper } from '@/lib/ai/camera';
import { createRealtimeInput, type RealtimeInputEvent } from '@/lib/input/realtime-input';

vi.mock('@/lib/input/realtime-input', () => ({ createRealtimeInput: vi.fn() }));

const camera = { centerX: 0.5, centerY: 0.5 };
const mouse = [100, -100, 0] as const;
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

function mockInput() {
  const events: RealtimeInputEvent[] = [];
  const send = vi.fn((event: RealtimeInputEvent) => {
    events.push(event);
    return Promise.resolve(true);
  });
  const dispose = vi.fn(() => {
    events.push({ type: 'release' });
    return Promise.resolve(true);
  });
  vi.mocked(createRealtimeInput).mockReturnValue({ owner: 'camera', send, dispose, release: dispose });
  return { send, dispose, events };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
});
afterEach(() => vi.useRealTimers());

describe('cameraPointerFree', () => {
  it('动作键 < 9 时 pointer 9 空闲（移动键不算）', () => {
    expect(cameraPointerFree([])).toBe(true);
    expect(cameraPointerFree(['w', 'a', 's', 'd', 'j', 'k'])).toBe(true);
  });

  it('动作键 ≥ 9 时 pointer 9 被占用', () => {
    const buttons = Array.from({ length: 9 }, (_, index) => `k${index}`);
    expect(cameraPointerFree(buttons)).toBe(false);
  });
});

describe('camera input lifecycle', () => {
  it('keeps legacy calls working, sends pointer 9 down/moves/up, then releases', async () => {
    const input = mockInput();
    const look = cameraLook('device', camera, mouse);
    await vi.runAllTimersAsync();
    await look;
    expect(createRealtimeInput).toHaveBeenCalledWith('device');
    expect(input.send).toHaveBeenCalledTimes(12);
    expect(input.events[0]).toEqual({ type: 'touch', phase: 'down', pointerId: 9, x: 0.5, y: 0.5 });
    expect(input.events[11]).toEqual({ type: 'touch', phase: 'up', pointerId: 9, x: 0.6, y: 0.4 });
    expect(input.events[12]).toEqual({ type: 'release' });
    expect(input.dispose).toHaveBeenCalledTimes(1);
  });

  it('reuses a swiper without disposing between successful swipes', async () => {
    const input = mockInput();
    const swiper = createCameraSwiper('device');
    const first = swiper.swipe(camera, mouse);
    await vi.runAllTimersAsync();
    await first;
    const second = swiper.swipe(camera, mouse);
    await vi.runAllTimersAsync();
    await second;
    expect(input.send).toHaveBeenCalledTimes(24);
    expect(input.dispose).not.toHaveBeenCalled();
    await swiper.dispose();
    await swiper.dispose();
    expect(input.dispose).toHaveBeenCalledTimes(1);
  });

  it('does not send down for a pre-aborted signal and releases the owner', async () => {
    const input = mockInput();
    const controller = new AbortController();
    controller.abort();
    await expect(cameraLook('device', camera, mouse, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(input.send).not.toHaveBeenCalled();
    expect(input.events).toEqual([{ type: 'release' }]);
  });

  it('disposes immediately during pending down and never sends a late move/up', async () => {
    const input = mockInput();
    const down = deferred<boolean>();
    input.send.mockImplementationOnce((event) => {
      input.events.push(event);
      return down.promise;
    });
    // Real realtime input release is ordered behind the in-flight RPC.
    input.dispose.mockImplementationOnce(async () => {
      await down.promise;
      input.events.push({ type: 'release' });
      return true;
    });
    const controller = new AbortController();
    const result = cameraLook('device', camera, mouse, controller.signal);
    const assertion = expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(input.send).toHaveBeenCalledTimes(1);
    controller.abort();
    expect(input.dispose).toHaveBeenCalledTimes(1);
    down.resolve(true);
    await assertion;
    await vi.runAllTimersAsync();
    expect(input.send).toHaveBeenCalledTimes(1);
    expect(input.events).toEqual([
      { type: 'touch', phase: 'down', pointerId: 9, x: 0.5, y: 0.5 },
      { type: 'release' },
    ]);
  });

  it('interrupts a pending delay, releases and never moves again after abort', async () => {
    const input = mockInput();
    const controller = new AbortController();
    const result = cameraLook('device', camera, mouse, controller.signal);
    const assertion = expect(result).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(0);
    expect(input.send).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);
    controller.abort();
    expect(input.dispose).toHaveBeenCalledTimes(1);
    await assertion;
    expect(vi.getTimerCount()).toBe(0);
    await vi.runAllTimersAsync();
    expect(input.send).toHaveBeenCalledTimes(2);
    expect(input.events.at(-1)).toEqual({ type: 'release' });
  });

  it('stops a reusable swiper during pending move and rejects future swipes', async () => {
    const input = mockInput();
    const move = deferred<boolean>();
    input.send.mockResolvedValueOnce(true).mockImplementationOnce(() => move.promise);
    const controller = new AbortController();
    const swiper = createCameraSwiper('device');
    const result = swiper.swipe(camera, mouse, controller.signal);
    const assertion = expect(result).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    expect(input.dispose).toHaveBeenCalledTimes(1);
    await assertion;
    move.resolve(true);
    await vi.runAllTimersAsync();
    await expect(swiper.swipe(camera, mouse)).rejects.toThrow('disposed');
    expect(input.send).toHaveBeenCalledTimes(2);
    expect(input.dispose).toHaveBeenCalledTimes(1);
  });

  it.each([1, 2, 12])('rejects false from send %i and releases without continuing', async (failedSend) => {
    const input = mockInput();
    for (let index = 1; index < failedSend; index += 1) input.send.mockResolvedValueOnce(true);
    input.send.mockResolvedValueOnce(false);
    const result = cameraLook('device', camera, mouse);
    const assertion = expect(result).rejects.toThrow('Camera input send failed');
    await vi.runAllTimersAsync();
    await assertion;
    expect(input.send).toHaveBeenCalledTimes(failedSend);
    expect(input.dispose).toHaveBeenCalledTimes(1);
  });

  it('releases on a rejected send', async () => {
    const input = mockInput();
    input.send.mockRejectedValueOnce(new Error('transport failed'));
    await expect(cameraLook('device', camera, mouse)).rejects.toThrow('transport failed');
    expect(input.dispose).toHaveBeenCalledTimes(1);
  });

  it('reports false disposal after a successful swipe', async () => {
    const input = mockInput();
    input.dispose.mockResolvedValueOnce(false);
    const result = cameraLook('device', camera, mouse);
    const assertion = expect(result).rejects.toThrow('Camera input disposal failed');
    await vi.runAllTimersAsync();
    await assertion;
  });

  it('reports disposal failure during abort', async () => {
    const input = mockInput();
    input.dispose.mockResolvedValueOnce(false);
    const controller = new AbortController();
    const swiper = createCameraSwiper('device');
    const result = swiper.swipe(camera, mouse, controller.signal);
    const assertion = expect(result).rejects.toThrow('Camera input disposal failed');
    controller.abort();
    await assertion;
    expect(input.dispose).toHaveBeenCalledTimes(1);
  });

  it('does not send for zero motion and still disposes cameraLook', async () => {
    const input = mockInput();
    await cameraLook('device', camera, [0, 0, 0]);
    expect(input.send).not.toHaveBeenCalled();
    expect(input.dispose).toHaveBeenCalledTimes(1);
  });
});
