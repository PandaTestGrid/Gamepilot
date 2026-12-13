/**
 * 运行时判定 hook：500ms 轮询、过期响应丢弃、label 清理、试跑成功/失败与旧引擎提示。
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { YoloRuntimeLive, YoloRuntimeProbe } from '@/lib/rpc';

const mocks = vi.hoisted(() => ({ live: vi.fn(), probe: vi.fn() }));
vi.mock('@/lib/rpc', () => ({
  recognizerLive: mocks.live,
  probeRecognizer: mocks.probe,
}));

import { useYoloRuntime } from './use-yolo-runtime';

const SPEC = {
  threshold: 0.3,
  imgsz: 640,
  tile: false,
  tileSize: 640,
  classes: ['小绿蛙'],
  roi: null,
  search: 'region',
} as const;

const LIVE: YoloRuntimeLive = {
  label: 'AI 1',
  exists: true,
  enabled: true,
  state: 'confirmed',
  score: 0.93,
  reason: 'hit',
  frameIndex: 1234,
  resultFrame: 1220,
  lagFrames: 14,
  frameAgeMs: 35,
  vote: 2,
  spec: SPEC,
};

const PROBE: YoloRuntimeProbe = {
  label: 'AI 1',
  dets: [{ class: '小绿蛙', conf: 0.95, bbox: [120, 240, 180, 300] }],
  ms: 45.2,
  inferMs: 40.1,
  queueMs: 5.1,
  device: 'cuda',
  width: 904,
  height: 1600,
  frameIndex: 1234,
  frameAgeMs: 18,
  pausedRuntimeMs: 3000,
  spec: SPEC,
};

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolver) => {
    resolve = resolver;
  });
  return { promise, resolve };
}

/** 冲掉一次 await 链（假定时器下不能等 waitFor）。 */
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** 让轮询定时器走一格并冲掉它触发的请求。 */
async function advance(ms = 500): Promise<void> {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.live.mockReset();
  mocks.probe.mockReset();
  mocks.live.mockResolvedValue(LIVE);
  mocks.probe.mockResolvedValue(PROBE);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useYoloRuntime', () => {
  it('enabled 且 label 存在时立即取一次，之后每 500ms 轮询', async () => {
    const { result } = renderHook(() =>
      useYoloRuntime({ deviceId: 'dev-1', label: 'AI 1', enabled: true }),
    );
    await flush();
    expect(mocks.live).toHaveBeenCalledTimes(1);
    expect(mocks.live).toHaveBeenLastCalledWith('dev-1', 'AI 1');
    expect(result.current.live).toEqual(LIVE);
    expect(result.current.liveError).toBeNull();

    await advance(499);
    expect(mocks.live).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(mocks.live).toHaveBeenCalledTimes(2);
    await advance(500);
    expect(mocks.live).toHaveBeenCalledTimes(3);
  });

  it('enabled=false / 没有 label 时不轮询', async () => {
    renderHook(() => useYoloRuntime({ deviceId: 'dev-1', label: 'AI 1', enabled: false }));
    await flush();
    expect(mocks.live).not.toHaveBeenCalled();

    renderHook(() => useYoloRuntime({ deviceId: 'dev-1', label: null, enabled: true }));
    await flush();
    expect(mocks.live).not.toHaveBeenCalled();
  });

  it('label 变成 null 后清掉定时器与旧判定', async () => {
    const initialProps: { label: string | null } = { label: 'AI 1' };
    const { result, rerender } = renderHook(
      ({ label }: { label: string | null }) =>
        useYoloRuntime({ deviceId: 'dev-1', label, enabled: true }),
      { initialProps },
    );
    await flush();
    expect(result.current.live).toEqual(LIVE);

    rerender({ label: null });
    await flush();
    expect(result.current.live).toBeNull();
    const calls = mocks.live.mock.calls.length;
    await advance(2000);
    expect(mocks.live).toHaveBeenCalledTimes(calls);
  });

  it('卸载后不再轮询', async () => {
    const { unmount } = renderHook(() =>
      useYoloRuntime({ deviceId: 'dev-1', label: 'AI 1', enabled: true }),
    );
    await flush();
    expect(mocks.live).toHaveBeenCalledTimes(1);
    unmount();
    await advance(2000);
    expect(mocks.live).toHaveBeenCalledTimes(1);
  });

  it('label 切换后丢弃旧请求的迟到响应', async () => {
    const first = deferred<YoloRuntimeLive>();
    const liveForSecond: YoloRuntimeLive = { ...LIVE, label: 'AI 2', score: 0.5, reason: 'no_hit', state: 'idle' };
    mocks.live.mockImplementationOnce(() => first.promise).mockResolvedValue(liveForSecond);
    const initialProps: { label: string | null } = { label: 'AI 1' };
    const { result, rerender } = renderHook(
      ({ label }: { label: string | null }) =>
        useYoloRuntime({ deviceId: 'dev-1', label, enabled: true }),
      { initialProps },
    );
    await flush();
    expect(result.current.live).toBeNull();

    rerender({ label: 'AI 2' });
    await flush();
    expect(result.current.live).toEqual(liveForSecond);

    act(() => {
      first.resolve({ ...LIVE, label: 'AI 1' });
    });
    await flush();
    expect(result.current.live).toEqual(liveForSecond);
  });

  it('probe 成功写结果并清掉旧错误', async () => {
    const { result } = renderHook(() =>
      useYoloRuntime({ deviceId: 'dev-1', label: 'AI 1', enabled: false }),
    );
    mocks.probe.mockRejectedValueOnce(new Error('没有画面'));
    let failed: YoloRuntimeProbe | null = null;
    await act(async () => {
      failed = await result.current.probe();
    });
    expect(failed).toBeNull();
    await flush();
    expect(result.current.probeError).toBe('没有画面');

    let succeeded: YoloRuntimeProbe | null = null;
    await act(async () => {
      succeeded = await result.current.probe();
    });
    expect(succeeded).toEqual(PROBE);
    expect(mocks.probe).toHaveBeenLastCalledWith('dev-1', 'AI 1');
    await flush();
    expect(result.current.probeResult).toEqual(PROBE);
    expect(result.current.probeError).toBeNull();
    expect(result.current.probing).toBe(false);
  });

  it('probe 失败返回 null 并写 probeError', async () => {
    const { result } = renderHook(() =>
      useYoloRuntime({ deviceId: 'dev-1', label: 'AI 1', enabled: true }),
    );
    mocks.probe.mockRejectedValueOnce(new Error('设备未连接'));
    let outcome: YoloRuntimeProbe | null = PROBE;
    await act(async () => {
      outcome = await result.current.probe();
    });
    expect(outcome).toBeNull();
    await flush();
    expect(result.current.probeResult).toBeNull();
    expect(result.current.probeError).toBe('设备未连接');
  });

  it('旧引擎没有 recognizer.probe：给出重启引擎的可读提示', async () => {
    const { result } = renderHook(() =>
      useYoloRuntime({ deviceId: 'dev-1', label: 'AI 1', enabled: true }),
    );
    mocks.probe.mockRejectedValueOnce(
      new Error('引擎返回错误: {"code":-32601,"message":"未知方法: recognizer.probe"}'),
    );
    await act(async () => {
      await result.current.probe();
    });
    await flush();
    expect(result.current.probeError).toContain('重启引擎');
  });

  it('旧引擎没有 recognizer.live：liveError 给重启引擎提示且不残留判定', async () => {
    mocks.live.mockRejectedValue(new Error('未知方法: recognizer.live'));
    const { result } = renderHook(() =>
      useYoloRuntime({ deviceId: 'dev-1', label: 'AI 1', enabled: true }),
    );
    await flush();
    expect(result.current.live).toBeNull();
    expect(result.current.liveError).toContain('重启引擎');
  });

  it('没有识别器时 probe 直接返回 null，不发请求', async () => {
    const { result } = renderHook(() =>
      useYoloRuntime({ deviceId: 'dev-1', label: null, enabled: true }),
    );
    let outcome: YoloRuntimeProbe | null = PROBE;
    await act(async () => {
      outcome = await result.current.probe();
    });
    expect(outcome).toBeNull();
    expect(mocks.probe).not.toHaveBeenCalled();
    expect(result.current.probeError).toBeNull();
  });
});
