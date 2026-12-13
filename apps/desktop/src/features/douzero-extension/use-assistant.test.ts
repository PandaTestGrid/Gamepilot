import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useAssistant } from './use-assistant';
import { defaultRecognizer } from './recognizer-settings';
import type { ExtensionSdk } from './sdk';
/** 识别只走定位器 + 分类器：测试里统一用一组固定的模型名。 */
const recognizer = { ...defaultRecognizer(), locatorModel: 'loc.pt', classifierModel: 'cls-1' };
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
it.each([
  { continuous: false, fail: false },
  { continuous: true, fail: false },
  { continuous: true, fail: true },
])(
  'coalesces live recognizer threshold changes without overlap or stale failure interruption %j',
  async ({ continuous, fail }) => {
    let finish: ((value: unknown) => void) | undefined;
    let reject: ((reason: Error) => void) | undefined;
    const captured = { frameId: 'A', imageBase64: 'pixels-A', width: 100, height: 100 };
    const invoke = vi.fn<ExtensionSdk['invoke']>((method) =>
      method === 'vision.detectClassify'
        ? new Promise((resolve, rejectPromise) => {
            finish = resolve;
            reject = rejectPromise;
          })
        : Promise.resolve(method === 'storage.get' ? { value: null } : captured),
    );
    const sdk: ExtensionSdk = {
      context: { device: { id: 'host', name: 'Host' } },
      invoke,
      onContextChanged: () => () => {},
    };
    const { result, unmount } = renderHook(() => useAssistant(sdk));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
    act(() =>
      result.current.configure({
        regions: { self: { x: 0, y: 0, width: 0.5, height: 0.5 } },
        recognizer,
      }),
    );
    await act(async () => {
      await result.current.sample(true);
    });
    invoke.mockClear();
    vi.useFakeTimers();
    act(() => {
      if (continuous) result.current.toggle();
      else void result.current.recognizeCurrent();
    });
    act(() => {
      result.current.setRecognizer({ minConfidence: 0.6 });
      result.current.setRecognizer({ minConfidence: 0.7 });
    });
    expect(result.current.settings.recognizer?.minConfidence).toBe(0.7);
    expect(result.current.running).toBe(continuous);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(invoke.mock.calls.filter(([method]) => method === 'storage.set')).toHaveLength(1);
    expect(invoke.mock.calls.filter(([method]) => method === 'vision.detectClassify')).toHaveLength(1);
    await act(async () => {
      if (fail) reject?.(new Error('旧请求失败'));
      else finish?.({ ...captured, detections: [], ambiguous: 0 });
      await Promise.resolve();
    });
    expect(result.current.latest).toEqual({});
    expect(result.current.running).toBe(continuous);
    expect(result.current.error).toBe('');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    const matches = invoke.mock.calls.filter(([method]) => method === 'vision.detectClassify');
    expect(matches).toHaveLength(2);
    expect(matches[1]?.[1]).toEqual(
      expect.objectContaining({ minConfidence: 0.7, ...(!continuous ? { frameId: 'A' } : {}) }),
    );
    expect(invoke.mock.calls.some(([method]) => method === 'vision.capture')).toBe(false);
    unmount();
    await act(async () => {
      finish?.({ ...captured, detections: [], ambiguous: 0 });
      await Promise.resolve();
    });
    expect(vi.getTimerCount()).toBe(0);
  },
);
it.each(['same', 'foreign-id', 'foreign-image', 'foreign-size', 'expired'])(
  'recognizes only the displayed screenshot and fails closed for %s',
  async (variant) => {
    const captured = { frameId: 'A', imageBase64: 'pixels-A', width: 100, height: 100 };
    const invoke = vi.fn<ExtensionSdk['invoke']>((method, params) => {
      if (method === 'storage.get') return Promise.resolve({ value: null });
      if (method === 'vision.capture') return Promise.resolve(captured);
      if (method === 'vision.detectClassify') {
        if (variant === 'expired') return Promise.reject(new Error('截图已失效'));
        return Promise.resolve({
          ...captured,
          detections: [],
          ambiguous: 0,
          ...(variant === 'foreign-id'
            ? { frameId: 'B' }
            : variant === 'foreign-image'
              ? { imageBase64: 'pixels-B' }
              : variant === 'foreign-size'
                ? { width: 200 }
                : {}),
          pinned: params?.frameId,
        });
      }
      return Promise.resolve({});
    });
    const sdk: ExtensionSdk = {
      context: { device: { id: 'host', name: 'Host' } },
      invoke,
      onContextChanged: () => () => {},
    };
    const { result } = renderHook(() => useAssistant(sdk));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
    await act(async () => {
      await result.current.recognizeCurrent();
    });
    expect(result.current.error).toBe('请先刷新截图');
    expect(invoke.mock.calls.some(([method]) => method.startsWith('vision.'))).toBe(false);
    await act(async () => {
      await result.current.sample(true);
    });
    act(() =>
      result.current.configure({
        regions: { self: { x: 0, y: 0, width: 0.5, height: 0.5 } },
        recognizer,
      }),
    );
    await act(async () => {
      await result.current.recognizeCurrent();
    });
    expect(invoke).toHaveBeenCalledWith(
      'vision.detectClassify',
      expect.objectContaining({ frameId: 'A', deviceId: 'host' }),
    );
    expect(invoke.mock.calls.filter(([method]) => method === 'vision.capture')).toHaveLength(1);
    expect(result.current.frame).toEqual(expect.objectContaining(captured));
    expect(result.current.error === '').toBe(variant === 'same');
  },
);
it('keeps pinned recognition preview-only without refreshing expired game evidence', async () => {
  let now = 1000;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  const captured = { frameId: 'A', imageBase64: 'pixels-A', width: 100, height: 100 };
  const invoke = vi.fn<ExtensionSdk['invoke']>((method) =>
    Promise.resolve(
      method === 'storage.get' ? { value: null } : { ...captured, detections: [], ambiguous: 0 },
    ),
  );
  const sdk: ExtensionSdk = {
    context: { device: { id: 'host', name: 'Host' } },
    invoke,
    onContextChanged: () => () => {},
  };
  const { result } = renderHook(() => useAssistant(sdk));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  act(() =>
    result.current.configure({
      regions: { self: { x: 0, y: 0, width: 0.5, height: 0.5 } },
      recognizer,
    }),
  );
  await act(async () => {
    await result.current.sample(true);
  });
  act(() =>
    result.current.deal(
      {
        landlord: 'self',
        initialHand: [3, 3, 3, 4, 4, 5, 6, 7, 8, 9, 10, 10, 11, 12, 13, 14, 17, 17, 20, 30],
        bottom: [3, 20, 30],
      },
      false,
    ),
  );
  const game = result.current.game;
  now = 30000;
  await act(async () => {
    await result.current.recognizeCurrent();
  });
  expect(result.current.game).toBe(game);
  await act(async () => {
    await result.current.analyze();
  });
  expect(result.current.error).not.toBe('');
  expect(invoke.mock.calls.some(([method]) => method === 'douzero.infer')).toBe(false);
  clock.mockRestore();
});
it('locks confirmed bottom cards, filters matcher work, ignores late responses, and unlocks on device change', async () => {
  let context!: Parameters<ExtensionSdk['onContextChanged']>[0];
  let finish: ((value: unknown) => void) | undefined;
  let deferred = false;
  const invoke = vi.fn<ExtensionSdk['invoke']>((method: string) =>
    method === 'vision.detectClassify'
      ? deferred
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : Promise.resolve({
            frameId: 'fresh',
            width: 100,
            height: 100,
            imageBase64: 'abc',
            detections: [],
            ambiguous: 0,
          })
      : Promise.resolve({ value: null }),
  );
  const sdk: ExtensionSdk = {
    context: { device: { id: 'host', name: 'Host' } },
    invoke,
    onContextChanged: (callback) => {
      context = callback;
      return () => {};
    },
  };
  const { result } = renderHook(() => useAssistant(sdk));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  act(() =>
    result.current.configure({
      regions: {
        hand: { x: 0, y: 0, width: 0.5, height: 0.5 },
        bottom: { x: 0.5, y: 0, width: 0.5, height: 0.5 },
      },
      recognizer,
    }),
  );
  const deal = {
    landlord: 'self' as const,
    initialHand: [3, 3, 3, 4, 4, 5, 6, 7, 8, 9, 10, 10, 11, 12, 13, 14, 17, 17, 20, 30],
    bottom: [3, 20, 30],
  };
  deferred = true;
  let pending: Promise<boolean>;
  act(() => {
    pending = result.current.sample();
  });
  act(() => result.current.deal(deal, false));
  expect(result.current.bottomConfirmed).toBe(true);
  await act(async () => {
    finish?.({ frameId: 'old', width: 100, height: 100, imageBase64: 'abc', detections: [], ambiguous: 0 });
    await pending;
  });
  expect(result.current.frame).toBeNull();
  deferred = false;
  await act(async () => {
    await result.current.sample();
  });
  const request = invoke.mock.calls.filter(([method]) => method === 'vision.detectClassify').at(-1);
  expect(request?.[1]).toEqual(
    expect.objectContaining({
      regions: [{ id: 'hand', x: 0, y: 0, width: 0.5, height: 0.5 }],
    }),
  );
  expect(result.current.latest.bottom).toEqual(deal.bottom);
  act(() =>
    result.current.configure({
      ...result.current.settings,
      regions: { bottom: { x: 0.5, y: 0, width: 0.5, height: 0.5 } },
    }),
  );
  const calls = invoke.mock.calls.length;
  await act(async () => {
    await result.current.sample();
  });
  act(() => result.current.toggle());
  expect(invoke.mock.calls).toHaveLength(calls);
  expect(result.current.status).toBe('底牌已确认');
  expect(result.current.running).toBe(false);
  act(() => context({ device: { id: 'other', name: 'Other' } }));
  expect(result.current.bottomConfirmed).toBe(false);
  expect(result.current.latest.bottom).toBeUndefined();
  await act(async () => {
    await result.current.sample();
  });
  expect(invoke.mock.calls.filter(([method]) => method === 'vision.detectClassify').at(-1)?.[1]).toEqual(
    expect.objectContaining({
      deviceId: 'other',
      regions: [{ id: 'bottom', x: 0.5, y: 0, width: 0.5, height: 0.5 }],
    }),
  );
});
it('waits only the remaining target interval and never overlaps a slow scan', async () => {
  let finish: ((value: unknown) => void) | undefined;
  const invoke = vi.fn((method: string) =>
    method === 'vision.detectClassify'
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : Promise.resolve({ value: null }),
  );
  const sdk: ExtensionSdk = {
    context: { device: { id: 'host', name: 'Host' } },
    invoke,
    onContextChanged: () => () => {},
  };
  const { result, unmount } = renderHook(() => useAssistant(sdk));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  act(() =>
    result.current.configure({
      regions: { self: { x: 0, y: 0, width: 0.5, height: 0.5 } },
      recognizer,
    }),
  );
  vi.useFakeTimers();
  act(() => result.current.toggle());
  expect(invoke.mock.calls.filter(([method]) => method === 'vision.detectClassify')).toHaveLength(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(invoke.mock.calls.filter(([method]) => method === 'vision.detectClassify')).toHaveLength(1);
  await act(async () => {
    finish?.({ frameId: 'one', width: 100, height: 100, imageBase64: 'abc', detections: [], ambiguous: 0 });
    await Promise.resolve();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(49);
  });
  expect(invoke.mock.calls.filter(([method]) => method === 'vision.detectClassify')).toHaveLength(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(invoke.mock.calls.filter(([method]) => method === 'vision.detectClassify')).toHaveLength(2);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(invoke.mock.calls.filter(([method]) => method === 'vision.detectClassify')).toHaveLength(2);
  unmount();
  await act(async () => {
    finish?.({ frameId: 'two', width: 100, height: 100, imageBase64: 'abc', detections: [], ambiguous: 0 });
    await Promise.resolve();
  });
  expect(vi.getTimerCount()).toBe(0);
});
it('does not pretend to recognize continuously before any recognition region is configured', async () => {
  const invoke = vi.fn((method: string) =>
    Promise.resolve(
      method === 'vision.detectClassify'
        ? { frameId: 'one', width: 200, height: 100, imageBase64: 'abc', detections: [], ambiguous: 0 }
        : { value: null },
    ),
  );
  const sdk: ExtensionSdk = {
    context: { device: { id: 'host', name: 'Host' } },
    invoke,
    onContextChanged: () => () => {},
  };
  const { result } = renderHook(() => useAssistant(sdk));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  act(() =>
    result.current.configure({
      regions: {},
      recognizer,
    }),
  );
  act(() => result.current.toggle());
  expect(result.current.running).toBe(false);
  expect(result.current.error).toBe('请先添加识别区域');
  await act(async () => {
    await result.current.sample();
  });
  expect(result.current.error).toBe('请先添加识别区域');
  expect(
    invoke.mock.calls.some(([method]) => method === 'vision.detect' || method === 'vision.capture'),
  ).toBe(false);
  act(() =>
    result.current.configure({
      ...result.current.settings,
      regions: { self: { x: 0.1, y: 0.2, width: 0.5, height: 0.3 } },
    }),
  );
  expect(result.current.settings.regions.self).toBeDefined();
  expect(result.current.error).toBe('');
  await act(async () => {
    result.current.toggle();
    await Promise.resolve();
  });
  expect(result.current.running).toBe(true);
  expect(result.current.error).toBe('');
  expect(result.current.status).toBe('识别中');
  act(() => result.current.pause());
  expect(result.current.status).toBe('已暂停');
  await act(async () => {
    await result.current.sample();
  });
  const matches = invoke.mock.calls.filter(([method]) => method === 'vision.detectClassify');
  expect(matches.length).toBeGreaterThanOrEqual(2);
  expect(matches[0]).toEqual(matches[matches.length - 1]);
});
it('stops continuous recognition on backend failure instead of pretending to keep running', async () => {
  const invoke = vi.fn((method: string) =>
    method === 'vision.detectClassify'
      ? Promise.reject(new Error('匹配失败'))
      : Promise.resolve({ value: null }),
  );
  const sdk: ExtensionSdk = {
    context: { device: { id: 'host', name: 'Host' } },
    invoke,
    onContextChanged: () => () => {},
  };
  const { result } = renderHook(() => useAssistant(sdk));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  act(() =>
    result.current.configure({
      regions: { self: { x: 0, y: 0, width: 0.5, height: 0.5 } },
      recognizer,
    }),
  );
  await act(async () => {
    result.current.toggle();
    await Promise.resolve();
  });
  await waitFor(() => expect(result.current.running).toBe(false));
  expect(result.current.error).toBe('匹配失败');
  expect(result.current.status).toBe('已暂停');
});
it('keeps cached screenshot for consecutive region edits, accepts overlap, clears on host change', async () => {
  let context!: (value: Parameters<Parameters<ExtensionSdk['onContextChanged']>[0]>[0]) => void;
  const invoke = vi.fn((method: string) =>
    Promise.resolve(
      method === 'storage.get'
        ? { value: null }
        : method === 'vision.models'
          ? { models: [] }
          : { frameId: 'one', width: 1600, height: 900, imageBase64: 'abc' },
    ),
  );
  const sdk: ExtensionSdk = {
    context: { device: { id: 'host', name: 'Host' } },
    invoke,
    onContextChanged: (callback) => {
      context = callback;
      return () => {};
    },
  };
  const { result } = renderHook(() => useAssistant(sdk));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  await act(() => result.current.sample(true));
  expect(result.current.frame?.frameId).toBe('one');
  act(() =>
    result.current.configure({
      ...result.current.settings,
      regions: { hand: { x: 0, y: 0, width: 0.4, height: 0.4 } },
    }),
  );
  expect(result.current.frame?.frameId).toBe('one');
  act(() =>
    result.current.configure({
      ...result.current.settings,
      regions: { ...result.current.settings.regions, bottom: { x: 0.6, y: 0.6, width: 0.3, height: 0.3 } },
    }),
  );
  expect(Object.keys(result.current.settings.regions)).toHaveLength(2);
  act(() =>
    result.current.configure({
      ...result.current.settings,
      regions: { ...result.current.settings.regions, self: { x: 0.1, y: 0.1, width: 0.3, height: 0.3 } },
    }),
  );
  expect(result.current.error).toBe('');
  expect(result.current.settings.regions.self).toEqual({ x: 0.1, y: 0.1, width: 0.3, height: 0.3 });
  act(() => context({ device: { id: 'next', name: 'Next' } }));
  expect(result.current.frame).toBeNull();
});
it('does not let delayed initial storage overwrite user configuration', async () => {
  let resolveStorage!: (value: unknown) => void;
  const sdk: ExtensionSdk = {
    context: { device: null },
    onContextChanged: () => () => {},
    invoke: vi.fn((method: string) =>
      method === 'storage.get'
        ? new Promise((resolve) => {
            resolveStorage = resolve;
          })
        : Promise.resolve({ models: [] }),
    ),
  };
  const { result } = renderHook(() => useAssistant(sdk));
  act(() =>
    result.current.configure({ ...result.current.settings, recognizer: { ...defaultRecognizer(), minConfidence: 0.8 } }),
  );
  await act(async () => {
    resolveStorage({ value: { assistant: { regions: {}, labelMap: {}, modelId: 'old', recognizer: { minConfidence: 0.55 } } } });
    await Promise.resolve();
  });
  expect(result.current.settings.recognizer?.minConfidence).toBe(0.8);
});

it('newGame drops the previous game and unlocks the bottom region so the next scan reads the new bottom', async () => {
  const invoke = vi.fn<ExtensionSdk['invoke']>((method: string) =>
    method === 'vision.detectClassify'
      ? Promise.resolve({ frameId: 'f', width: 100, height: 100, imageBase64: 'abc', detections: [], ambiguous: 0 })
      : Promise.resolve({ value: null }),
  );
  const sdk: ExtensionSdk = {
    context: { device: { id: 'host', name: 'Host' } },
    invoke,
    onContextChanged: () => () => {},
  };
  const { result } = renderHook(() => useAssistant(sdk));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  act(() =>
    result.current.configure({
      regions: { hand: { x: 0, y: 0, width: 0.5, height: 0.5 }, bottom: { x: 0.5, y: 0, width: 0.5, height: 0.5 } },
      recognizer: { ...defaultRecognizer(), locatorModel: 'loc.pt', classifierModel: 'cls-1' },
    }),
  );
  act(() =>
    result.current.deal(
      { landlord: 'up', initialHand: [3, 3, 3, 4, 4, 5, 6, 7, 8, 9, 10, 10, 11, 12, 13, 14, 17], bottom: [3, 20, 30] },
      false,
    ),
  );
  expect(result.current.game).not.toBeNull();
  expect(result.current.bottomConfirmed).toBe(true);
  act(() => result.current.newGame());
  expect(result.current.game).toBeNull();
  expect(result.current.bottomConfirmed).toBe(false);
  expect(result.current.landlordChoice).toBeNull();
  expect(result.current.latest.bottom).toBeUndefined();
  await act(async () => {
    await result.current.sample();
  });
  const request = invoke.mock.calls.filter(([method]) => method === 'vision.detectClassify').at(-1)?.[1] as { regions: { id: string }[] };
  expect(request.regions.map((region) => region.id).sort()).toEqual(['bottom', 'hand']);
});

it('chooseLandlord: 没有牌局只记选择；农民局里上家和下家互换直接生效，改成「我」就按新地主重新开局', async () => {
  const invoke = vi.fn<ExtensionSdk['invoke']>(() => Promise.resolve({ value: null }));
  const sdk: ExtensionSdk = {
    context: { device: { id: 'host', name: 'Host' } },
    invoke,
    onContextChanged: () => () => {},
  };
  const { result } = renderHook(() => useAssistant(sdk));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  act(() => result.current.chooseLandlord('up'));
  expect(result.current.landlordChoice).toBe('up');
  expect(result.current.game).toBeNull();
  act(() =>
    result.current.deal(
      { landlord: 'up', initialHand: [3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17], bottom: [3, 20, 30] },
      false,
    ),
  );
  act(() => result.current.chooseLandlord('down'));
  expect(result.current.game?.landlord).toBe('down');
  act(() => result.current.chooseLandlord('self'));
  expect(result.current.game).toBeNull();
  expect(result.current.landlordChoice).toBe('self');
});

it('analyze: 识别结果超过 10 秒没更新时先自动重读画面再给建议，不再报「画面已过期」', async () => {
  const hand = [3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17, 17, 20, 30];
  const invoke = vi.fn<ExtensionSdk['invoke']>((method: string) => {
    if (method === 'vision.detectClassify')
      return Promise.resolve({ frameId: 'same', width: 100, height: 100, imageBase64: 'abc', detections: [], ambiguous: 0 });
    if (method === 'model.infer') return Promise.resolve({ result: { action: [3, 3], value: 0.5, candidates: [] } });
    return Promise.resolve({ value: null });
  });
  const sdk: ExtensionSdk = {
    context: { device: { id: 'host', name: 'Host' } },
    invoke,
    onContextChanged: () => () => {},
  };
  const { result } = renderHook(() => useAssistant(sdk));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  act(() =>
    result.current.configure({
      regions: { hand: { x: 0, y: 0, width: 0.5, height: 0.5 } },
      recognizer,
    }),
  );
  act(() => result.current.deal({ landlord: 'self', initialHand: hand, bottom: [3, 20, 30] }, false));
  const realNow = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(realNow + 60_000);
  try {
    invoke.mockClear();
    await act(async () => {
      await result.current.analyze();
    });
    const methods = invoke.mock.calls.map(([method]) => method);
    expect(methods.indexOf('vision.detectClassify')).toBeGreaterThanOrEqual(0);
    expect(methods.indexOf('vision.detectClassify')).toBeLessThan(methods.indexOf('model.infer'));
    expect(result.current.error).toBe('');
    expect(result.current.advice?.action).toEqual([3, 3]);
  } finally {
    clock.mockRestore();
  }
});

it('自动提示：连续识别中轮到我时自动算建议，同一个决策点只算一次，没有手动入口也不弹错', async () => {
  const hand = [3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17, 17, 20, 30];
  const invoke = vi.fn<ExtensionSdk['invoke']>((method: string) => {
    if (method === 'vision.detectClassify')
      return Promise.resolve({ frameId: 'same', width: 100, height: 100, imageBase64: 'abc', detections: [], ambiguous: 0 });
    if (method === 'model.infer') return Promise.resolve({ result: { action: [3, 3], value: 0.5, candidates: [] } });
    return Promise.resolve({ value: null });
  });
  const sdk: ExtensionSdk = {
    context: { device: { id: 'host', name: 'Host' } },
    invoke,
    onContextChanged: () => () => {},
  };
  const { result } = renderHook(() => useAssistant(sdk));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  act(() =>
    result.current.configure({
      regions: { hand: { x: 0, y: 0, width: 0.5, height: 0.5 } },
      recognizer,
    }),
  );
  act(() => result.current.deal({ landlord: 'self', initialHand: hand, bottom: [3, 20, 30] }, false));
  expect(invoke.mock.calls.some(([method]) => method === 'model.infer')).toBe(false);
  act(() => result.current.toggle());
  await waitFor(() => expect(result.current.advice?.action).toEqual([3, 3]));
  const infers = () => invoke.mock.calls.filter(([method]) => method === 'model.infer').length;
  expect(infers()).toBe(1);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
  });
  expect(infers()).toBe(1);
  expect(result.current.error).toBe('');
  act(() => result.current.pause());
});

function dealFrame(hand: number[], bottom: number[], up: number[] = []) {
  const box = (index: number) => ({ x: index, y: 1, width: 1, height: 2 });
  const detect = (region: string, ranks: number[]) =>
    ranks.map((rank, index) => ({ label: String(rank), confidence: 0.95, regionId: region, box: box(index) }));
  return {
    frameId: `frame-${Math.random()}`,
    width: 100,
    height: 100,
    imageBase64: 'abc',
    ambiguous: 0,
    detections: [...detect('hand', hand), ...detect('bottom', bottom), ...detect('up', up)],
  };
}

/** 和引擎一样，只返回请求里带的区域的检测结果。 */
function answer(frame: ReturnType<typeof dealFrame>, params?: Record<string, unknown>) {
  const asked = ((params?.regions as { id: string }[] | undefined) ?? []).map((region) => region.id);
  return { ...frame, detections: frame.detections.filter((item) => asked.includes(item.regionId)) };
}

async function autoStartSetup(frames: () => ReturnType<typeof dealFrame>) {
  const invoke = vi.fn<ExtensionSdk['invoke']>((method: string, params?: Record<string, unknown>) =>
    method === 'vision.detectClassify' ? Promise.resolve(answer(frames(), params)) : Promise.resolve({ value: null }),
  );
  const sdk: ExtensionSdk = {
    context: { device: { id: 'host', name: 'Host' } },
    invoke,
    onContextChanged: () => () => {},
  };
  const view = renderHook(() => useAssistant(sdk));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  act(() =>
    view.result.current.configure({
      regions: {
        hand: { x: 0, y: 0, width: 0.5, height: 0.5 },
        bottom: { x: 0.5, y: 0, width: 0.4, height: 0.4 },
        up: { x: 0, y: 0.5, width: 0.5, height: 0.4 },
      },
      recognizer: { ...defaultRecognizer(), locatorModel: 'loc.pt', classifierModel: 'cls-1' },
    }),
  );
  return view;
}

it('自动开局：手牌 20 张 + 三张底牌连续几帧稳定，不用设置牌局就建好牌局（我是地主）', async () => {
  const hand = [3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17, 17, 20, 30];
  const { result } = await autoStartSetup(() => dealFrame(hand, [3, 20, 30]));
  expect(result.current.game).toBeNull();
  act(() => result.current.toggle());
  await waitFor(() => expect(result.current.game?.landlord).toBe('self'), { timeout: 4000 });
  expect(result.current.game?.hand).toHaveLength(20);
  expect(result.current.game?.bottom).toEqual([3, 20, 30]);
  expect(result.current.bottomConfirmed).toBe(true);
  act(() => result.current.pause());
});

it('自动开局：手牌 17 张时，看上家先出牌判断地主；点座位选了地主就直接用', async () => {
  const farmer = [3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17];
  const first = await autoStartSetup(() => dealFrame(farmer, [3, 4, 5], [6, 7, 8, 9, 10]));
  act(() => first.result.current.toggle());
  await waitFor(() => expect(first.result.current.game?.landlord).toBe('up'), { timeout: 4000 });
  act(() => first.result.current.pause());
  first.unmount();
  const second = await autoStartSetup(() => dealFrame(farmer, [3, 4, 5]));
  act(() => second.result.current.chooseLandlord('down'));
  act(() => second.result.current.toggle());
  await waitFor(() => expect(second.result.current.game?.landlord).toBe('down'), { timeout: 4000 });
  act(() => second.result.current.pause());
});

it('自动开局：17 张又不知道谁是地主时不开局，也不报错', async () => {
  const farmer = [3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17];
  const { result } = await autoStartSetup(() => dealFrame(farmer, [3, 4, 5]));
  act(() => result.current.toggle());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
  });
  expect(result.current.game).toBeNull();
  expect(result.current.error).toBe('');
  act(() => result.current.pause());
});

it('静止的画面也算稳定：对手出的牌留在桌上、画面不再变化，连续几次读数一致就记入牌局并轮到我', async () => {
  const farmer = [3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17];
  // 每次都是同一个画面标识（画面完全没变）
  const { result } = await autoStartSetup(() => ({ ...dealFrame(farmer, [3, 4, 5], [6, 7, 8, 9, 10]), frameId: 'still' }));
  act(() => result.current.deal({ landlord: 'up', initialHand: farmer, bottom: [3, 4, 5] }, false));
  expect(result.current.game?.turn).toBe('up');
  act(() => result.current.toggle());
  await waitFor(() => expect(result.current.game?.history).toEqual([{ seat: 'up', cards: [6, 7, 8, 9, 10] }]), {
    timeout: 4000,
  });
  expect(result.current.game?.turn).toBe('self');
  act(() => result.current.pause());
});

it('点分析：当场连读当前画面，把对手刚出的牌记进牌局，再直接给出分析结果', async () => {
  const farmer = [3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17];
  const frame = { ...dealFrame(farmer, [3, 4, 5], [6, 7, 8, 9, 10]), frameId: 'still' };
  const invoke = vi.fn<ExtensionSdk['invoke']>((method: string, params?: Record<string, unknown>) => {
    if (method === 'vision.detectClassify') return Promise.resolve(answer(frame, params));
    if (method === 'model.infer') return Promise.resolve({ result: { action: [11], value: 0.4, candidates: [] } });
    return Promise.resolve({ value: null });
  });
  const sdk: ExtensionSdk = {
    context: { device: { id: 'host', name: 'Host' } },
    invoke,
    onContextChanged: () => () => {},
  };
  const { result } = renderHook(() => useAssistant(sdk));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  act(() =>
    result.current.configure({
      regions: {
        hand: { x: 0, y: 0, width: 0.5, height: 0.5 },
        up: { x: 0, y: 0.5, width: 0.5, height: 0.4 },
      },
      recognizer: { ...defaultRecognizer(), locatorModel: 'loc.pt', classifierModel: 'cls-1' },
    }),
  );
  act(() => result.current.deal({ landlord: 'up', initialHand: farmer, bottom: [3, 4, 5] }, false));
  expect(result.current.game?.turn).toBe('up');
  expect(result.current.running).toBe(false);
  await act(async () => {
    await result.current.analyze();
  });
  expect(result.current.game?.history).toEqual([{ seat: 'up', cards: [6, 7, 8, 9, 10] }]);
  expect(result.current.advice?.action).toEqual([11]);
  expect(result.current.error).toBe('');
});

it('对调上家下家：识别不停、不提示配置变更，已记的牌局跟着对调（推断的地主也对调）', async () => {
  const farmer = [3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17];
  const { result } = await autoStartSetup(() => dealFrame(farmer, [3, 4, 5], [6, 7, 8, 9, 10]));
  act(() => result.current.toggle());
  await waitFor(() => expect(result.current.game?.landlord).toBe('up'), { timeout: 4000 });
  expect(result.current.running).toBe(true);
  act(() => result.current.setSeatRegions({ self: 'self', up: 'down', down: 'up' }));
  expect(result.current.running).toBe(true);
  expect(result.current.game?.landlord).toBe('down');
  expect(result.current.error).toBe('');
  await act(async () => {
    await result.current.analyze();
  });
  expect(result.current.error).not.toContain('配置已变更');
  act(() => result.current.pause());
});

async function clockSetup(clockSide: () => 'self' | 'left' | 'right' | null) {
  const hand = [3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17, 17, 20, 30];
  const view = await autoStartSetup(() => {
    const frame = dealFrame(hand, [3, 20, 30]);
    const side = clockSide();
    return { ...frame, turnClock: side ? { seat: side, box: { x: 1, y: 1, width: 5, height: 5 }, score: 0.3 } : null } as typeof frame;
  });
  act(() =>
    view.result.current.configure({
      regions: { hand: { x: 0, y: 0, width: 0.5, height: 0.5 } },
      recognizer: { ...defaultRecognizer(), locatorModel: 'loc.pt', classifierModel: 'cls-1' },
    }),
  );
  act(() => view.result.current.deal({ landlord: 'self', initialHand: hand, bottom: [3, 20, 30] }, false));
  act(() => view.result.current.manual('self', [3], false));
  expect(view.result.current.game?.turn).toBe('down');
  return view;
}

it('闹钟回到我这边：两家都没出牌就记成不要，不用等超时，轮到我', async () => {
  const { result } = await clockSetup(() => 'self');
  for (let round = 0; round < 3; round += 1)
    await act(async () => {
      await result.current.sample();
    });
  expect(result.current.game?.history.slice(-2)).toEqual([
    { seat: 'down', cards: [] },
    { seat: 'up', cards: [] },
  ]);
  expect(result.current.game?.turn).toBe('self');
});

it('闹钟还停在下家身上：他还在想，回合再久也不记成不要，只有闹钟离开才算', async () => {
  const { result } = await clockSetup(() => 'right');
  const real = Date.now();
  let clock = real;
  const spy = vi.spyOn(Date, 'now').mockImplementation(() => clock);
  try {
    for (let round = 0; round < 8; round += 1) {
      clock = real + round * 2500;
      await act(async () => {
        await result.current.sample();
      });
    }
    expect(result.current.game?.turn).toBe('down');
    expect(result.current.game?.history.slice(-1)).toEqual([{ seat: 'self', cards: [3] }]);
  } finally {
    spy.mockRestore();
  }
});
it('闹钟补记的「不要」记错了：他的新牌随后稳定出现，就撤销那次不要并记入他的出牌', async () => {
  const hand = [3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17, 17, 20, 30];
  let side: 'self' | null = 'self';
  let showUp: number[] = [];
  const { result } = await autoStartSetup(() => {
    const frame = dealFrame(hand, [3, 20, 30]);
    return {
      ...frame,
      detections: [
        ...frame.detections,
        ...showUp.map((rank, index) => ({ label: String(rank), confidence: 0.95, regionId: 'up', box: { x: index, y: 1, width: 1, height: 2 } })),
      ],
      turnClock: side ? { seat: side, box: { x: 1, y: 1, width: 5, height: 5 }, score: 0.3 } : null,
    } as typeof frame;
  });
  act(() =>
    result.current.configure({
      regions: { hand: { x: 0, y: 0, width: 0.5, height: 0.5 }, up: { x: 0.5, y: 0.5, width: 0.5, height: 0.4 } },
      recognizer: { ...defaultRecognizer(), locatorModel: 'loc.pt', classifierModel: 'cls-1' },
    }),
  );
  act(() => result.current.deal({ landlord: 'self', initialHand: hand, bottom: [3, 20, 30] }, false));
  act(() => result.current.manual('self', [3], false));
  for (let round = 0; round < 3; round += 1)
    await act(async () => {
      await result.current.sample();
    });
  expect(result.current.game?.history.slice(-2)).toEqual([
    { seat: 'down', cards: [] },
    { seat: 'up', cards: [] },
  ]);
  side = null;
  showUp = [4];
  for (let round = 0; round < 6; round += 1)
    await act(async () => {
      await result.current.sample();
    });
  expect(result.current.game?.history.slice(-1)).toEqual([{ seat: 'up', cards: [4] }]);
});
it('用户标了闹钟区域：闹钟报的是区域 id，按座位绑定换成座位，补记中间没出牌的人', async () => {
  const hand = [3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17, 17, 20, 30];
  const { result } = await autoStartSetup(() => {
    const frame = dealFrame(hand, [3, 20, 30]);
    return {
      ...frame,
      turnClock: { seat: 'up', source: 'regions', box: { x: 1, y: 1, width: 5, height: 5 }, score: 0.3 },
    } as typeof frame;
  });
  act(() =>
    result.current.configure({
      regions: {
        hand: { x: 0, y: 0, width: 0.5, height: 0.5 },
        clockUp: { x: 0.3, y: 0.2, width: 0.1, height: 0.2 },
      },
      recognizer: { ...defaultRecognizer(), locatorModel: 'loc.pt', classifierModel: 'cls-1' },
    }),
  );
  act(() => result.current.deal({ landlord: 'self', initialHand: hand, bottom: [3, 20, 30] }, false));
  act(() => result.current.manual('self', [3], false));
  for (let round = 0; round < 3; round += 1)
    await act(async () => {
      await result.current.sample();
    });
  // 「上家闹钟」= 上家出牌区那一侧：闹钟在上家身上，下家没出牌 → 下家不要，轮到上家
  expect(result.current.game?.history.slice(-1)).toEqual([{ seat: 'down', cards: [] }]);
  expect(result.current.game?.turn).toBe('up');
});
