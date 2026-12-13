import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useYoloRecording } from '@/features/device/yolo/useYoloRecording';

const { meta, start, stop, remove, status, drop } = vi.hoisted(() => ({
  drop: vi.fn(),
  status: vi.fn().mockResolvedValue({ active: false }),
  meta: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('@/lib/rpc', () => ({
  recordingMeta: meta,
  recordingDropFrames: drop,
  recordingStatus: status,
  recordingStart: start,
  recordingStop: stop,
  recordingDelete: remove,
}));

beforeEach(() => {
  vi.resetAllMocks();
  status.mockResolvedValue({ active: false });
  stop.mockResolvedValue({ active: false });
  remove.mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

function options() {
  return {
    deviceId: 'dev',
    getFrameFps: () => 24,
    getFrame: vi.fn(() => Promise.resolve(null)),
    setSnapshot: vi.fn(),
    lastIndexRef: { current: null },
    cursorRef: { current: 0 },
    setFrameNote: vi.fn(),
    setCursorAt: vi.fn(),
    setFollowing: vi.fn(),
    setPlaying: vi.fn(),
    setPreview: vi.fn(),
    showFrame: vi.fn(() => Promise.resolve()),
    takingRef: { current: null },
  };
}

describe('useYoloRecording 性能和浏览位置', () => {
  it('restoring the same recordings repeatedly never deletes the retained engine files', () => {
    const config = options();
    const { result } = renderHook(() => useYoloRecording(config));
    const takes = [
      { id: 'take-1', recordingId: 'saved-rec', label: '录制 1', indices: [1, 5], createdAt: 1 },
    ];
    act(() => result.current.restoreTakes(takes, 'take-1'));
    act(() => result.current.restoreTakes([...takes], 'take-1'));
    expect(remove).not.toHaveBeenCalled();
    expect(result.current.takes).toEqual(takes);
    act(() => result.current.restoreTakes([], null));
    expect(remove).toHaveBeenCalledWith('dev', 'saved-rec');
  });
  it('uses media token for restored take mutation and physical device for new capture', async () => {
    drop.mockResolvedValue({ indices: [5] });
    start.mockResolvedValue({ recordingId: 'new-live' });
    meta.mockResolvedValue({ indices: [], hasMore: false });
    const config = { ...options(), mediaSessionId: 'dataset-media:one' };
    const { result } = renderHook(() => useYoloRecording(config));
    const take = { id: 'take', recordingId: 'restored', label: '录制', indices: [1, 5], createdAt: 1 };
    act(() => result.current.restoreTakes([take], 'take'));
    await act(async () => {
      await result.current.dropFrames([1]);
    });
    expect(drop).toHaveBeenCalledWith('dataset-media:one', 'restored', [1]);
    act(() => result.current.removeTake('take'));
    expect(remove).toHaveBeenCalledWith('dataset-media:one', 'restored');
    await act(async () => {
      await result.current.toggleRecording();
    });
    expect(start).toHaveBeenCalledWith('dev', 5);
  });
  it('does not request physical recording discovery or start while offline', async () => {
    const config = { ...options(), deviceId: '', mediaSessionId: 'dataset-media:one' };
    const { result } = renderHook(() => useYoloRecording(config));
    await act(async () => {
      await result.current.toggleRecording();
    });
    expect(status).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(config.setFrameNote).toHaveBeenCalledWith('请先连接设备');
  });
  it('打开时恢复引擎中仍在录制的任务，显示停止入口并读取已有帧', async () => {
    status.mockResolvedValueOnce({ active: true, recordingId: 'orphan', sampleEvery: 10 });
    meta.mockResolvedValue({ indices: [10, 20], hasMore: false });
    const { result } = renderHook(() => useYoloRecording(options()));
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.recording).toBe(true);
    expect(result.current.activeRecordingRef.current).toBe('orphan');
    expect(result.current.liveTake?.indices).toEqual([10, 20]);
    expect(result.current.sampleEvery).toBe(10);
    expect(start).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('打开会话的同步重置不丢掉随后发现的引擎录制，卸载只停止不删除', async () => {
    let discover!: (value: { active: true; recordingId: string }) => void;
    status.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          discover = resolve;
        }),
    );
    meta.mockResolvedValue({ indices: [1], hasMore: false });
    const { result, unmount } = renderHook(() => useYoloRecording(options()));
    act(() => result.current.resetRecordings());
    await act(async () => {
      discover({ active: true, recordingId: 'orphan' });
      await Promise.resolve();
    });
    expect(result.current.recording).toBe(true);
    unmount();
    expect(stop).toHaveBeenCalledWith('dev', 'orphan');
    expect(remove).not.toHaveBeenCalled();
  });

  it('开始冲突后接回已有录制，不自动停止删除或重启', async () => {
    const config = options();
    const { result } = renderHook(() => useYoloRecording(config));
    await act(async () => {
      await Promise.resolve();
    });
    start.mockRejectedValueOnce(new Error('已有正在进行的录屏，请先停止'));
    status.mockResolvedValueOnce({ active: true, recordingId: 'orphan', sampleEvery: 5 });
    meta.mockResolvedValue({ indices: [10], hasMore: false });
    await act(async () => {
      await result.current.toggleRecording();
    });
    expect(result.current.recording).toBe(true);
    expect(result.current.activeRecordingRef.current).toBe('orphan');
    expect(stop).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('停止失败保留录制ID与停止按钮，再次停止可保存素材', async () => {
    start.mockResolvedValue({ recordingId: 'rec' });
    meta.mockResolvedValue({ indices: [1, 2], hasMore: false });
    status
      .mockResolvedValueOnce({ active: false })
      .mockResolvedValueOnce({ active: true, recordingId: 'rec' });
    stop.mockRejectedValueOnce(new Error('暂时失败')).mockResolvedValueOnce({ active: false });
    const { result } = renderHook(() => useYoloRecording(options()));
    await act(async () => {
      await result.current.toggleRecording();
    });
    await act(async () => {
      await result.current.toggleRecording();
    });
    expect(result.current.recording).toBe(true);
    expect(result.current.activeRecordingRef.current).toBe('rec');
    await act(async () => {
      await result.current.toggleRecording();
    });
    expect(result.current.recording).toBe(false);
    expect(result.current.takes[0]?.indices).toEqual([1, 2]);
  });

  it('关闭编辑器停止所属录制，晚到的开始响应也会停止，不删除其他素材', async () => {
    let finish!: (value: { recordingId: string }) => void;
    start.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    stop.mockResolvedValue({ active: false });
    const { result, unmount } = renderHook(() => useYoloRecording(options()));
    let work!: Promise<void>;
    act(() => {
      work = result.current.toggleRecording();
    });
    unmount();
    await act(async () => {
      finish({ recordingId: 'late' });
      await work;
    });
    expect(stop).toHaveBeenCalledWith('dev', 'late');
  });
  it('fps变化不重启轮询或从头读取，新增帧不把浏览光标推尾，fps在开始时冻结', async () => {
    vi.useFakeTimers();
    start.mockResolvedValue({ recordingId: 'rec' });
    meta
      .mockResolvedValueOnce({ indices: [100, 101], hasMore: false })
      .mockResolvedValueOnce({ indices: [102, 103], hasMore: false });
    const config = options();
    const { result, rerender } = renderHook((props) => useYoloRecording(props), { initialProps: config });
    await act(async () => {
      await result.current.toggleRecording();
    });
    expect(meta).toHaveBeenCalledExactlyOnceWith('dev', 'rec', undefined);
    expect(result.current.liveTake?.fps).toBe(24 / 5);
    expect(config.setCursorAt).not.toHaveBeenCalled();
    expect(config.setFollowing).not.toHaveBeenCalled();
    expect(config.setPlaying).not.toHaveBeenCalled();
    rerender({ ...config, getFrameFps: () => 29.97 });
    expect(meta).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(meta).toHaveBeenLastCalledWith('dev', 'rec', 101);
    expect(result.current.liveTake?.indices).toEqual([100, 101, 102, 103]);
    expect(result.current.liveTake?.fps).toBe(24 / 5);
    expect(config.setCursorAt).not.toHaveBeenCalled();
  });

  it('停止录制只保存素材，不冻结/替换画面，不停止回放或清除检测结果', async () => {
    vi.useFakeTimers();
    start.mockResolvedValue({ recordingId: 'rec' });
    stop.mockResolvedValue({ active: false });
    meta.mockResolvedValue({ indices: [100, 101], hasMore: false });
    const config = options();
    const { result } = renderHook(() => useYoloRecording(config));
    await act(async () => {
      await result.current.toggleRecording();
    });
    await act(async () => {
      await result.current.toggleRecording();
    });
    expect(result.current.takes).toHaveLength(1);
    expect(config.setFollowing).not.toHaveBeenCalled();
    expect(config.setPlaying).not.toHaveBeenCalled();
    expect(config.setPreview).not.toHaveBeenCalled();
    expect(config.setSnapshot).not.toHaveBeenCalled();
    expect(config.getFrame).not.toHaveBeenCalled();
    expect(config.setCursorAt).not.toHaveBeenCalled();
  });

  it('默认每5帧采一张，自定义间隔传给引擎，录制期间锁定且有效fps除以间隔', async () => {
    start.mockResolvedValue({ recordingId: 'sampled' });
    stop.mockResolvedValue({ active: false });
    meta.mockResolvedValue({ indices: [100, 110], hasMore: false });
    const config = options();
    const { result } = renderHook(() => useYoloRecording(config));
    expect(result.current.sampleEvery).toBe(5);
    act(() => result.current.setSampleEvery(10));
    await act(async () => {
      await result.current.toggleRecording();
    });
    expect(start).toHaveBeenCalledExactlyOnceWith('dev', 10);
    act(() => result.current.setSampleEvery(2));
    expect(result.current.sampleEvery).toBe(10);
    expect(result.current.liveTake?.fps).toBe(2.4);
    await act(async () => {
      await result.current.toggleRecording();
    });
    expect(result.current.takes[0]?.fps).toBe(2.4);
    for (const invalid of [0, 301, 1.5, NaN]) act(() => result.current.setSampleEvery(invalid));
    expect(result.current.sampleEvery).toBe(10);
    act(() => result.current.setSampleEvery(300));
    expect(result.current.sampleEvery).toBe(300);
  });

  it('慢轮询不重叠，等待上一轮完成才允许下一轮', async () => {
    vi.useFakeTimers();
    start.mockResolvedValue({ recordingId: 'rec' });
    let finish: ((value: { indices: number[]; hasMore: boolean }) => void) | undefined;
    meta.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const config = options();
    const { result } = renderHook(() => useYoloRecording(config));
    await act(async () => {
      await result.current.toggleRecording();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1400);
    });
    expect(meta).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish?.({ indices: [100], hasMore: false });
      await Promise.resolve();
    });
    meta.mockResolvedValue({ indices: [101], hasMore: false });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(meta).toHaveBeenCalledTimes(2);
    expect(meta).toHaveBeenLastCalledWith('dev', 'rec', 100);
  });
});
