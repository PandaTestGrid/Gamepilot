import { describe, expect, it, vi } from 'vitest';

import { FrameMediaStore, frameMediaKey, type FrameMediaFetcher } from './frame-media-store';

function frame(index: number, size = 10) {
  return { index, requestedIndex: index, jpeg: `jpeg-${index}`, width: size, height: size, ts: 0 };
}

function fetcher(overrides: Partial<FrameMediaFetcher> = {}): FrameMediaFetcher {
  return {
    frame: vi.fn((index: number) => Promise.resolve(frame(index))),
    ...overrides,
  };
}

describe('FrameMediaStore', () => {
  it('同一帧并发只请求一次，结果进缓存', async () => {
    const source = fetcher();
    const store = new FrameMediaStore(source);
    const [first, second] = await Promise.all([store.fetchFrame(5), store.fetchFrame(5)]);
    expect(source.frame).toHaveBeenCalledTimes(1);
    expect(source.frame).toHaveBeenCalledWith(5, undefined);
    expect(first?.index).toBe(5);
    expect(second).toEqual(first);
    expect(store.getFrame(5)).toEqual(first);
    await store.fetchFrame(5);
    expect(source.frame).toHaveBeenCalledTimes(1);
  });

  it('缩略图优先走引擎 thumbAt，不拉整帧', async () => {
    const thumb = vi.fn((index: number) =>
      Promise.resolve({ index, jpeg: `thumb-${index}`, width: 160, height: 90 }),
    );
    const source = fetcher({ thumb });
    const store = new FrameMediaStore(source);
    store.requestThumb(7, 'rec-1');
    await vi.waitFor(() =>
      expect(store.getThumb(frameMediaKey(7, 'rec-1'))).toBe('data:image/jpeg;base64,thumb-7'),
    );
    expect(thumb).toHaveBeenCalledWith(7, 'rec-1');
    expect(source.frame).not.toHaveBeenCalled();
    // 已缓存后不再重复请求
    store.requestThumb(7, 'rec-1');
    await Promise.resolve();
    expect(thumb).toHaveBeenCalledTimes(1);
  });

  it('旧引擎没有 thumbAt 时回退整帧（环境不支持降采样就保留整帧 URL）', async () => {
    const source = fetcher();
    const store = new FrameMediaStore(source);
    store.requestThumb(3, 'rec-1');
    await vi.waitFor(() => expect(store.getThumb(frameMediaKey(3, 'rec-1'))).toBeDefined());
    expect(source.frame).toHaveBeenCalledWith(3, 'rec-1');
    expect(store.getThumb(frameMediaKey(3, 'rec-1'))).toBe('data:image/jpeg;base64,jpeg-3');
  });

  it('缩略图并发受限，且通知只驱动订阅者', async () => {
    const pending: Array<(value: { index: number; jpeg: string; width: number; height: number }) => void> =
      [];
    const thumb = vi.fn(
      (index: number) =>
        new Promise<{ index: number; jpeg: string; width: number; height: number }>((resolve) => {
          pending.push((value) => resolve(value));
          void index;
        }),
    );
    const store = new FrameMediaStore(fetcher({ thumb }), { thumbConcurrency: 2 });
    const listener = vi.fn();
    store.subscribe(listener);
    store.requestThumb(1, 'rec-1');
    store.requestThumb(2, 'rec-1');
    store.requestThumb(3, 'rec-1');
    expect(thumb).toHaveBeenCalledTimes(2);
    pending.shift()?.({ index: 1, jpeg: 'a', width: 10, height: 10 });
    await vi.waitFor(() => expect(thumb).toHaveBeenCalledTimes(3));
    expect(listener).toHaveBeenCalled();
  });

  it('清空会话后迟到响应不写回缓存', async () => {
    let resolve: ((value: ReturnType<typeof frame>) => void) | undefined;
    const source = fetcher({
      frame: vi.fn(
        () =>
          new Promise<ReturnType<typeof frame>>((done) => {
            resolve = done;
          }),
      ),
    });
    const store = new FrameMediaStore(source);
    const request = store.fetchFrame(9);
    store.clear();
    resolve?.(frame(9));
    await expect(request).resolves.toBeNull();
    expect(store.getFrame(9)).toBeUndefined();
  });

  it('整帧缓存按 LRU 淘汰最久未用的', async () => {
    const store = new FrameMediaStore(fetcher(), { frameLimit: 2 });
    await store.fetchFrame(1);
    await store.fetchFrame(2);
    await store.fetchFrame(1); // 命中，1 变成最近
    await store.fetchFrame(3); // 淘汰 2
    expect(store.getFrame(1)).toBeDefined();
    expect(store.getFrame(2)).toBeUndefined();
    expect(store.getFrame(3)).toBeDefined();
  });

  it('同一张图对应多帧时老标注匹配返回 null（不猜）', async () => {
    const source = fetcher({
      frame: vi.fn((index: number) =>
        Promise.resolve({ index, requestedIndex: index, jpeg: 'same', width: 10, height: 10, ts: 0 }),
      ),
    });
    const store = new FrameMediaStore(source);
    await store.fetchFrame(1);
    expect(store.indexForImage('data:image/jpeg;base64,same')).toBe(1);
    await store.fetchFrame(2);
    expect(store.indexForImage('data:image/jpeg;base64,same')).toBeNull();
  });
});
