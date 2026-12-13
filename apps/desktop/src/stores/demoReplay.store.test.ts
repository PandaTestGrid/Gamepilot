import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runKeyboardControl } from '@/lib/ai/keyboard-control';
import { startDemoRecording } from '@/lib/ai/demo-recorder';
import { capturedAction } from '@/lib/ai/demo-dataset';
import { listDatasets, readDataset } from '@/lib/rpc/datasets';
import { useActionModelStore } from '@/stores/actionModel.store';
import { useDemoRecorderStore } from '@/stores/demoRecorder.store';
import { useDemoReplayStore } from '@/stores/demoReplay.store';
import { useDemoReviewStore } from '@/stores/demoReview.store';
import { useDeviceStore } from '@/stores/device.store';
import { useGameProfileStore } from '@/stores/gameProfile.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';

vi.mock('@/lib/ai/keyboard-control', () => ({ runKeyboardControl: vi.fn() }));
vi.mock('@/lib/ai/demo-recorder', () => ({ startDemoRecording: vi.fn() }));
vi.mock('@/lib/rpc/datasets', () => ({ listDatasets: vi.fn(), readDataset: vi.fn() }));

const action = capturedAction({ keys: ['w'], vector: { dx: 0, dy: 0 } }, []);
const sample = { index: 0, t: 0, action, frame: 'frame.jpg' };
const pause = vi.fn();
const getActions = vi.fn(() => [action]);
const stop = vi.fn(() => Promise.resolve({ dir: 'datasets/current', count: 1 }));

beforeEach(() => {
  vi.resetAllMocks();
  getActions.mockReturnValue([action]);
  stop.mockResolvedValue({ dir: 'datasets/current', count: 1 });
  vi.mocked(startDemoRecording).mockReturnValue({
    pause,
    resume: vi.fn(),
    reset: vi.fn(() => Promise.resolve()),
    stop,
    getActions,
  });
  useDemoReplayStore.setState({
    replaying: false,
    paused: false,
    progress: 0,
    total: 0,
    trail: [],
    playedSamples: 0,
    error: null,
  });
  useDemoRecorderStore.setState({ running: false, paused: false, count: 0 });
  useDemoReviewStore.setState({ open: false, samples: [] });
  useActionModelStore.setState({ running: false });
  useKeyboardMapStore.setState({ editing: false });
  useDeviceStore.setState({
    activeId: 'device',
    devices: [
      {
        id: 'device',
        name: 'Device',
        uri: 'Android:///',
        kind: 'android',
        status: 'connected',
        resolution: [720, 1280],
        fps: 10,
      },
    ],
  });
  useGameProfileStore.setState({
    activeId: 'game',
    profiles: [
      {
        id: 'game',
        name: 'Game',
        packageName: '',
        note: '',
        buttons: [],
        joystick: { centerX: 0.2, centerY: 0.8, radius: 0.1 },
      },
    ],
  });
  vi.mocked(listDatasets).mockResolvedValue({
    datasets: [
      { datasetId: 'old', startedAt: 1, count: 1, task: '', dir: '' },
      { datasetId: 'unfinished', startedAt: 3, count: 0, task: '', dir: '' },
      { datasetId: 'latest', startedAt: 2, count: 1, task: '', dir: '' },
    ],
  });
  vi.mocked(readDataset).mockResolvedValue({ meta: {}, samples: [sample] });
});

afterEach(async () => {
  useDemoReplayStore.getState().stopReplay();
  await useDemoRecorderStore.getState().stop();
  vi.useRealTimers();
});

describe('回放启动暂停与重置', () => {
  it('停止录制后先重置再回放，首次回放仍能加载已保存示范', async () => {
    useDemoReplayStore.getState().stopReplay();
    useDemoReplayStore.getState().resetReplay();
    vi.mocked(runKeyboardControl).mockResolvedValue('ok');
    await useDemoReplayStore.getState().resumeReplay();
    expect(listDatasets).toHaveBeenCalledOnce();
    expect(runKeyboardControl).toHaveBeenCalledOnce();
    expect(useDemoReplayStore.getState().error).toBeNull();
  });
  it.each([1, 3])('从采样 %s 继续时仅剩空动作或已到结尾，正常完成而不报整段无按键', async (played) => {
    vi.useFakeTimers();
    const idle = capturedAction({ keys: [], vector: { dx: 0, dy: 0 } }, []);
    useDemoReviewStore.setState({
      samples: [action, idle, idle].map((value) => ({ ...sample, action: value })),
    });
    let finish!: () => void;
    vi.mocked(runKeyboardControl).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve('cancelled');
        }),
    );
    const first = useDemoReplayStore.getState().replay();
    await vi.advanceTimersByTimeAsync(played * 200);
    expect(useDemoReplayStore.getState().playedSamples).toBe(played);
    useDemoReplayStore.getState().pauseReplay();
    finish();
    await first;
    await useDemoReplayStore.getState().resumeReplay();
    expect(runKeyboardControl).toHaveBeenCalledOnce();
    expect(useDemoReplayStore.getState()).toMatchObject({
      playedSamples: 3,
      replaying: false,
      paused: false,
      error: null,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('读取示范未完成时暂停，再启动重新使用原加载入口，旧读取返回不覆盖继续结果', async () => {
    vi.useFakeTimers();
    let finishOld!: (value: Awaited<ReturnType<typeof readDataset>>) => void;
    vi.mocked(readDataset).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOld = resolve;
        }),
    );
    vi.mocked(runKeyboardControl).mockResolvedValue('ok');
    const first = useDemoReplayStore.getState().replayDirect();
    await vi.advanceTimersByTimeAsync(0);
    expect(readDataset).toHaveBeenCalledOnce();
    useDemoReplayStore.getState().pauseReplay();
    await useDemoReplayStore.getState().resumeReplay();
    expect(readDataset).toHaveBeenCalledTimes(2);
    expect(runKeyboardControl).toHaveBeenCalledOnce();
    expect(useDemoReplayStore.getState()).toMatchObject({
      playedSamples: 1,
      error: null,
      replaying: false,
      paused: false,
    });
    finishOld({ meta: {}, samples: [] });
    await first;
    expect(useDemoReplayStore.getState()).toMatchObject({ playedSamples: 1, error: null });
  });

  it('停止后继续不复活旧加载入口，也不制造空示范错误', async () => {
    useDemoReplayStore.getState().stopReplay();
    await useDemoReplayStore.getState().resumeReplay();
    expect(readDataset).not.toHaveBeenCalled();
    expect(runKeyboardControl).not.toHaveBeenCalled();
    expect(useDemoReplayStore.getState()).toMatchObject({ replaying: false, paused: false, error: null });
  });

  it('暂停释放输入并冻结红点，启动从已播放采样继续而不是回到开头', async () => {
    vi.useFakeTimers();
    const actions = Array.from({ length: 10 }, () => action);
    useDemoReviewStore.setState({ samples: actions.map((value) => ({ ...sample, action: value })) });
    let finish!: () => void;
    let signal: AbortSignal | undefined;
    vi.mocked(runKeyboardControl).mockImplementationOnce((_args, currentSignal) => {
      signal = currentSignal;
      return new Promise((resolve) => {
        finish = () => resolve('cancelled');
      });
    });
    const first = useDemoReplayStore.getState().replay();
    await vi.advanceTimersByTimeAsync(600);
    expect(useDemoReplayStore.getState().playedSamples).toBe(3);
    useDemoReplayStore.getState().pauseReplay();
    expect(signal?.aborted).toBe(true);
    expect(useDemoReplayStore.getState()).toMatchObject({ replaying: true, paused: true, playedSamples: 3 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(useDemoReplayStore.getState().playedSamples).toBe(3);
    finish();
    await first;
    vi.mocked(runKeyboardControl).mockResolvedValueOnce('ok');
    await useDemoReplayStore.getState().resumeReplay();
    expect(vi.mocked(runKeyboardControl).mock.calls[1]?.[0]).toMatchObject({
      events: [
        { atMs: 0, phase: 'down', key: 'w' },
        { atMs: 1400, phase: 'up', key: 'w' },
      ],
    });
    expect(useDemoReplayStore.getState()).toMatchObject({
      replaying: false,
      paused: false,
      playedSamples: 10,
    });
  });

  it('立即继续也先等旧计划释放输入，abort失败不误报完成或推进到结尾', async () => {
    vi.useFakeTimers();
    useDemoReviewStore.setState({ samples: Array.from({ length: 10 }, () => sample) });
    let rejectPlan!: (reason: Error) => void;
    vi.mocked(runKeyboardControl).mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectPlan = reject;
        }),
    );
    const first = useDemoReplayStore.getState().replay();
    await vi.advanceTimersByTimeAsync(400);
    useDemoReplayStore.getState().pauseReplay();
    const resumed = useDemoReplayStore.getState().resumeReplay();
    await vi.advanceTimersByTimeAsync(0);
    expect(runKeyboardControl).toHaveBeenCalledOnce();
    expect(useDemoReplayStore.getState().playedSamples).toBe(2);
    vi.mocked(runKeyboardControl).mockResolvedValueOnce('ok');
    rejectPlan(new Error('aborted'));
    await first;
    await resumed;
    expect(runKeyboardControl).toHaveBeenCalledTimes(2);
    expect(useDemoReplayStore.getState()).toMatchObject({ playedSamples: 10, error: null, paused: false });
  });

  it('重置中止输入并让红点回起点，停止清除暂停状态', async () => {
    vi.useFakeTimers();
    useDemoReviewStore.setState({ samples: Array.from({ length: 10 }, () => sample) });
    let finish!: () => void;
    vi.mocked(runKeyboardControl).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve('cancelled');
        }),
    );
    const pending = useDemoReplayStore.getState().replay();
    await vi.advanceTimersByTimeAsync(600);
    useDemoReplayStore.getState().resetReplay();
    expect(useDemoReplayStore.getState()).toMatchObject({ paused: true, playedSamples: 0, progress: 0 });
    expect(vi.getTimerCount()).toBe(0);
    finish();
    await pending;
    useDemoReplayStore.getState().stopReplay();
    expect(useDemoReplayStore.getState()).toMatchObject({ replaying: false, paused: false });
  });
});

describe('回放小地图进度', () => {
  const movement = (keys: string[]): string => capturedAction({ keys, vector: { dx: 0, dy: 0 } }, []);

  function startPending(actions: string[]) {
    useDemoReviewStore.setState({ samples: actions.map((value) => ({ ...sample, action: value })) });
    let complete!: () => void;
    vi.mocked(runKeyboardControl).mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          complete = () => resolve('ok');
        }),
    );
    const pending = useDemoReplayStore.getState().replay();
    return { pending, complete: () => complete() };
  }

  it('全路线来自可执行按键，不使用录制镜头；单个8秒段内每200ms推进', async () => {
    vi.useFakeTimers();
    const actions = [
      movement(['w']),
      movement(['w', 'd']),
      movement([]),
      ...Array.from({ length: 37 }, () => movement(['a'])),
    ];
    const { pending, complete } = startPending(actions);
    await vi.advanceTimersByTimeAsync(0);
    expect(useDemoReplayStore.getState().trail).toHaveLength(40);
    expect(useDemoReplayStore.getState().trail.slice(0, 3)).toEqual([
      { dx: 0, dy: -1 },
      { dx: 1 / Math.hypot(1, 1), dy: -1 / Math.hypot(1, 1) },
      { dx: 0, dy: 0 },
    ]);
    expect(useDemoReplayStore.getState().trail.every((vector) => !('yaw' in vector))).toBe(true);
    expect(useDemoReplayStore.getState().playedSamples).toBe(0);
    await vi.advanceTimersByTimeAsync(199);
    expect(useDemoReplayStore.getState().playedSamples).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(useDemoReplayStore.getState()).toMatchObject({ playedSamples: 1, progress: 0 });
    await vi.advanceTimersByTimeAsync(400);
    expect(useDemoReplayStore.getState()).toMatchObject({ playedSamples: 3, progress: 0 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(useDemoReplayStore.getState().playedSamples).toBe(40);
    complete();
    await pending;
    expect(useDemoReplayStore.getState()).toMatchObject({ replaying: false, playedSamples: 40, progress: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('取消立即清除timer并冻结当前位置，旧执行返回不能污染新回放', async () => {
    vi.useFakeTimers();
    const old = startPending(Array.from({ length: 40 }, () => movement(['w'])));
    await vi.advanceTimersByTimeAsync(600);
    expect(useDemoReplayStore.getState().playedSamples).toBe(3);
    useDemoReplayStore.getState().stopReplay();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(useDemoReplayStore.getState().playedSamples).toBe(3);
    const current = startPending(Array.from({ length: 8 }, () => movement(['d'])));
    await vi.advanceTimersByTimeAsync(200);
    expect(useDemoReplayStore.getState().playedSamples).toBe(1);
    old.complete();
    await old.pending;
    expect(useDemoReplayStore.getState()).toMatchObject({ replaying: true, playedSamples: 1 });
    expect(useDemoReplayStore.getState().trail).toEqual(Array.from({ length: 8 }, () => ({ dx: 1, dy: 0 })));
    await vi.advanceTimersByTimeAsync(200);
    expect(useDemoReplayStore.getState().playedSamples).toBe(2);
    current.complete();
    await current.pending;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('跳过整段无输入时下一段用原始采样偏移，段内无输入采样仍计数', async () => {
    vi.useFakeTimers();
    const actions = [
      ...Array.from({ length: 40 }, () => movement([])),
      movement(['w']),
      movement([]),
      movement(['d']),
    ];
    const { pending, complete } = startPending(actions);
    await vi.advanceTimersByTimeAsync(0);
    expect(runKeyboardControl).toHaveBeenCalledOnce();
    expect(useDemoReplayStore.getState()).toMatchObject({ playedSamples: 40, total: 1 });
    expect(useDemoReplayStore.getState().trail).toHaveLength(43);
    await vi.advanceTimersByTimeAsync(400);
    expect(useDemoReplayStore.getState().playedSamples).toBe(42);
    complete();
    await pending;
    expect(useDemoReplayStore.getState().playedSamples).toBe(43);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('跨8秒段时保留采样偏移，上一段timer不会继续更新', async () => {
    vi.useFakeTimers();
    const first = startPending(Array.from({ length: 43 }, () => movement(['w'])));
    let finishSecond!: () => void;
    vi.mocked(runKeyboardControl).mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finishSecond = () => resolve('ok');
        }),
    );
    await vi.advanceTimersByTimeAsync(8000);
    expect(useDemoReplayStore.getState().playedSamples).toBe(40);
    first.complete();
    await vi.advanceTimersByTimeAsync(0);
    expect(runKeyboardControl).toHaveBeenCalledTimes(2);
    expect(useDemoReplayStore.getState()).toMatchObject({ progress: 1, playedSamples: 40 });
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(400);
    expect(useDemoReplayStore.getState().playedSamples).toBe(42);
    finishSecond();
    await first.pending;
    expect(useDemoReplayStore.getState()).toMatchObject({ progress: 2, playedSamples: 43 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('执行失败清除timer，纯无输入路线仍按原行为拒绝回放', async () => {
    vi.useFakeTimers();
    vi.mocked(runKeyboardControl).mockRejectedValueOnce(new Error('输入失败'));
    useDemoReviewStore.setState({ samples: [sample] });
    await useDemoReplayStore.getState().replay();
    expect(useDemoReplayStore.getState()).toMatchObject({
      replaying: false,
      error: '输入失败',
      playedSamples: 0,
    });
    expect(vi.getTimerCount()).toBe(0);
    useDemoReviewStore.setState({ samples: [{ ...sample, action: movement([]) }] });
    await useDemoReplayStore.getState().replay();
    expect(useDemoReplayStore.getState()).toMatchObject({
      playedSamples: 0,
      trail: [],
      error: '这段示范里没有按键动作可以重放',
    });
    expect(runKeyboardControl).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('直接回放', () => {
  it('暂停当前录制后从内存回放，不保存、不读取示范、不打开复核窗口', async () => {
    useDemoRecorderStore.getState().start();
    await useDemoReplayStore.getState().replayDirect();
    expect(pause).toHaveBeenCalled();
    expect(pause.mock.invocationCallOrder[0]).toBeLessThan(getActions.mock.invocationCallOrder[0]!);
    expect(useDemoRecorderStore.getState()).toMatchObject({ running: true, paused: true });
    expect(stop).not.toHaveBeenCalled();
    expect(listDatasets).not.toHaveBeenCalled();
    expect(runKeyboardControl).toHaveBeenCalledWith(
      {
        mode: 'mapped',
        events: [
          { atMs: 0, phase: 'down', key: 'w' },
          { atMs: 200, phase: 'up', key: 'w' },
        ],
      },
      expect.any(AbortSignal),
      { allowBackground: true },
    );
    expect(useDemoReplayStore.getState()).toMatchObject({
      replaying: false,
      progress: 1,
      total: 1,
      error: null,
    });
    expect(useDemoReviewStore.getState().open).toBe(false);
  });

  it('没有当前录制时选择最新非空的已保存示范，而非复核窗口中的旧样本', async () => {
    useDemoReviewStore.setState({ samples: [{ ...sample, action: '' }] });
    await useDemoReplayStore.getState().replayDirect();
    expect(readDataset).toHaveBeenCalledWith('latest');
    expect(runKeyboardControl).toHaveBeenCalledOnce();
    expect(useDemoReviewStore.getState().open).toBe(false);
  });

  it('当前录制为空时不偷偷回退到旧示范', async () => {
    getActions.mockReturnValue([]);
    useDemoRecorderStore.getState().start();
    await useDemoReplayStore.getState().replayDirect();
    expect(useDemoReplayStore.getState().error).toBe('这段示范没有可重放的帧');
    expect(listDatasets).not.toHaveBeenCalled();
    expect(runKeyboardControl).not.toHaveBeenCalled();
  });

  it.each(['model', 'editing', 'device', 'profile'])('阻止不安全回放：%s', async (reason) => {
    if (reason === 'model') useActionModelStore.setState({ running: true });
    if (reason === 'editing') useKeyboardMapStore.setState({ editing: true });
    if (reason === 'device') useDeviceStore.setState({ activeId: '' });
    if (reason === 'profile') useGameProfileStore.setState({ activeId: '' });
    await useDemoReplayStore.getState().replayDirect();
    expect(useDemoReplayStore.getState().error).toBeTruthy();
    expect(listDatasets).not.toHaveBeenCalled();
    expect(runKeyboardControl).not.toHaveBeenCalled();
  });

  it('没有保存示范或读取失败时给出错误', async () => {
    vi.mocked(listDatasets).mockResolvedValueOnce({ datasets: [] });
    await useDemoReplayStore.getState().replayDirect();
    expect(useDemoReplayStore.getState().error).toBe('没有可回放的已保存示范');
    vi.mocked(readDataset).mockRejectedValueOnce(new Error('读取失败'));
    await useDemoReplayStore.getState().replayDirect();
    expect(useDemoReplayStore.getState()).toMatchObject({ replaying: false, error: '读取失败' });
  });

  it('加载期间也阻止重复点击，停止后不执行延迟返回的示范', async () => {
    let resolve!: (value: Awaited<ReturnType<typeof readDataset>>) => void;
    vi.mocked(readDataset).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const pending = useDemoReplayStore.getState().replayDirect();
    await vi.waitFor(() => expect(readDataset).toHaveBeenCalledOnce());
    expect(useDemoReplayStore.getState().replaying).toBe(true);
    await useDemoReplayStore.getState().replayDirect();
    expect(listDatasets).toHaveBeenCalledOnce();
    useDemoReplayStore.getState().stopReplay();
    resolve({ meta: {}, samples: [sample] });
    await pending;
    expect(runKeyboardControl).not.toHaveBeenCalled();
    expect(useDemoReplayStore.getState().error).toBeNull();
  });

  it('执行时停止会中止当前计划且不继续后续段', async () => {
    vi.mocked(readDataset).mockResolvedValue({ meta: {}, samples: Array.from({ length: 41 }, () => sample) });
    let release!: () => void;
    vi.mocked(runKeyboardControl).mockImplementationOnce(async (_args, signal) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      expect(signal?.aborted).toBe(true);
      return 'stopped';
    });
    const pending = useDemoReplayStore.getState().replayDirect();
    await vi.waitFor(() => expect(runKeyboardControl).toHaveBeenCalledOnce());
    useDemoReplayStore.getState().stopReplay();
    release();
    await pending;
    expect(runKeyboardControl).toHaveBeenCalledOnce();
    expect(useDemoReplayStore.getState()).toMatchObject({ replaying: false, progress: 0, error: null });
  });

  it('没有按键动作或执行失败时结束回放并保留错误', async () => {
    vi.mocked(readDataset).mockResolvedValueOnce({ meta: {}, samples: [{ ...sample, action: '' }] });
    await useDemoReplayStore.getState().replayDirect();
    expect(useDemoReplayStore.getState().error).toBe('这段示范里没有按键动作可以重放');
    expect(runKeyboardControl).not.toHaveBeenCalled();
    vi.mocked(runKeyboardControl).mockRejectedValueOnce(new Error('输入失败'));
    await useDemoReplayStore.getState().replayDirect();
    expect(useDemoReplayStore.getState()).toMatchObject({ replaying: false, error: '输入失败' });
  });

  it('加载时设备切换后不向新设备发送操作', async () => {
    vi.mocked(readDataset).mockImplementationOnce(() => {
      useDeviceStore.setState({
        activeId: 'other',
        devices: [
          {
            id: 'other',
            name: 'Other',
            uri: 'Android:///',
            kind: 'android',
            status: 'connected',
            resolution: [720, 1280],
            fps: 10,
          },
        ],
      });
      return Promise.resolve({ meta: {}, samples: [sample] });
    });
    await useDemoReplayStore.getState().replayDirect();
    expect(runKeyboardControl).not.toHaveBeenCalled();
    expect(useDemoReplayStore.getState().error).toBe('设备或游戏档案已切换，请重新回放');
  });

  it('停止后旧加载返回不会清除新回放的运行状态', async () => {
    let resolveOld!: (value: Awaited<ReturnType<typeof readDataset>>) => void;
    vi.mocked(readDataset).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    );
    const old = useDemoReplayStore.getState().replayDirect();
    await vi.waitFor(() => expect(readDataset).toHaveBeenCalledOnce());
    useDemoReplayStore.getState().stopReplay();
    let finishNew!: () => void;
    vi.mocked(runKeyboardControl).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishNew = () => resolve('ok');
        }),
    );
    const current = useDemoReplayStore.getState().replayDirect();
    await vi.waitFor(() => expect(runKeyboardControl).toHaveBeenCalledOnce());
    resolveOld({ meta: {}, samples: [sample] });
    await old;
    expect(useDemoReplayStore.getState().replaying).toBe(true);
    finishNew();
    await current;
    expect(useDemoReplayStore.getState().replaying).toBe(false);
  });

  it('保留复核窗口选中示范的原回放入口', async () => {
    useDemoReviewStore.setState({ samples: [sample] });
    await useDemoReplayStore.getState().replay();
    expect(runKeyboardControl).toHaveBeenCalledOnce();
    expect(listDatasets).not.toHaveBeenCalled();
  });
});
