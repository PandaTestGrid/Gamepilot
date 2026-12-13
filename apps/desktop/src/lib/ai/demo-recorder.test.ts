import { beforeEach, expect, it, vi } from 'vitest';

import { capturedAction, keyToToken, vectorToKeys } from './demo-dataset';
import { startDemoRecording } from './demo-recorder';
import { appendDatasetFrames, resetDataset, startDataset, stopDataset } from '@/lib/rpc/datasets';
import { fetchFrame } from '@/lib/rpc';
import { encodeFrame } from './action-frame';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';
import type { GameProfile } from '@/stores/gameProfile.store';

vi.mock('@/lib/rpc/datasets', () => ({
  startDataset: vi.fn(),
  appendDatasetFrames: vi.fn(),
  stopDataset: vi.fn(),
  resetDataset: vi.fn(),
}));
vi.mock('@/lib/rpc', () => ({ fetchFrame: vi.fn() }));
vi.mock('./action-frame', () => ({ encodeFrame: vi.fn() }));

const buttons = [
  { key: 'j', label: '普攻', x: 0.8, y: 0.6, modelKey: 'LB' },
  { key: 'k', label: '跳', x: 0.9, y: 0.5 },
] as const;
const profile: GameProfile = {
  id: 'game',
  name: 'Game',
  packageName: '',
  note: '',
  joystick: { centerX: 0.2, centerY: 0.7, radius: 0.1 },
  buttons: [
    { key: 'j', label: '普攻', x: 0.8, y: 0.6, modelKey: 'LB' },
    { key: 'k', label: '跳', x: 0.9, y: 0.5 },
  ],
};

beforeEach(() => {
  vi.resetAllMocks();
  useKeyboardMapStore.setState({ pressedKeys: ['w'], vector: { dx: 0, dy: 0 } });
  vi.mocked(fetchFrame).mockResolvedValue(new ArrayBuffer(1));
  vi.mocked(encodeFrame).mockResolvedValue({ base64: 'img', dataUrl: 'img', width: 480, height: 216 });
  vi.mocked(startDataset).mockResolvedValue({ datasetId: 'd1', dir: 'C:/datasets/d1' });
  vi.mocked(appendDatasetFrames).mockResolvedValue({ count: 1 });
  vi.mocked(stopDataset).mockResolvedValue({ dir: 'C:/datasets/d1', count: 1 });
  vi.mocked(resetDataset).mockResolvedValue({ count: 0 });
});

it('把按住的 W 和已映射动作键写成 6 组相同的动作串', () => {
  expect(vectorToKeys({ dx: 1, dy: -1 })).toEqual(['w', 'd']);
  expect(keyToToken('j', buttons)).toBe('LB');
  expect(keyToToken('k', buttons)).toBe('K');
  const action = capturedAction({ keys: ['w', 'j'], vector: { dx: 0, dy: 0 } }, buttons);
  expect(action).toBe('<|action_start|>0 0 0 ; W LB ; W LB ; W LB ; W LB ; W LB ; W LB<|action_end|>');
});

it('摇杆方向也记进动作，未映射的键不产生 token', () => {
  const action = capturedAction({ keys: ['x'], vector: { dx: 0, dy: -1 } }, buttons);
  expect(action).toBe('<|action_start|>0 0 0 ; W ; W ; W ; W ; W ; W<|action_end|>');
});

it.each(['fetch', 'encode'])('暂停丢弃正在 %s 的帧，恢复也不补录回放动作', async (stage) => {
  vi.useFakeTimers();
  try {
    let finish!: () => void;
    if (stage === 'fetch') {
      vi.mocked(fetchFrame).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(new ArrayBuffer(1));
          }),
      );
    } else {
      vi.mocked(encodeFrame).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve({ base64: 'img', dataUrl: 'img', width: 480, height: 216 });
          }),
      );
    }
    const onSample = vi.fn();
    const recorder = startDemoRecording('android:a', profile, '', onSample, vi.fn());
    await vi.advanceTimersByTimeAsync(200);
    recorder.pause();
    recorder.resume(); // 即使马上恢复，之前的异步帧也已失效
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(onSample).not.toHaveBeenCalled();
    expect(recorder.getActions()).toEqual([]);
    recorder.pause();
    const fetched = vi.mocked(fetchFrame).mock.calls.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchFrame).toHaveBeenCalledTimes(fetched);
    recorder.resume();
    await vi.advanceTimersByTimeAsync(200);
    expect(onSample).toHaveBeenCalledOnce();
    expect(recorder.getActions()).toHaveLength(1);
    await recorder.stop();
  } finally {
    vi.useRealTimers();
  }
});

it.each(['fetch', 'encode'])('重置清除缓存且丢弃未完成的 %s 采样，之后从0重录', async (stage) => {
  vi.useFakeTimers();
  try {
    const onSample = vi.fn();
    const recorder = startDemoRecording('d', profile, '', onSample, vi.fn());
    await vi.advanceTimersByTimeAsync(200);
    expect(recorder.getActions()).toHaveLength(1);
    let finish!: () => void;
    if (stage === 'fetch')
      vi.mocked(fetchFrame).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(new ArrayBuffer(1));
          }),
      );
    else
      vi.mocked(encodeFrame).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve({ base64: 'img', dataUrl: 'img', width: 480, height: 216 });
          }),
      );
    await vi.advanceTimersByTimeAsync(200);
    await recorder.reset();
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(recorder.getActions()).toEqual([]);
    expect(resetDataset).toHaveBeenCalledWith('d1');
    await vi.advanceTimersByTimeAsync(200);
    expect(recorder.getActions()).toHaveLength(1);
    expect(onSample.mock.lastCall?.[0]).toBe(1);
    await recorder.stop();
    expect(appendDatasetFrames).toHaveBeenLastCalledWith('d1', 0, expect.any(Array));
  } finally {
    vi.useRealTimers();
  }
});

it('重置等待已发送的append完成，清除之后不补写旧样本', async () => {
  vi.useFakeTimers();
  try {
    let finish!: () => void;
    vi.mocked(appendDatasetFrames).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ count: 10 });
        }),
    );
    const recorder = startDemoRecording('d', profile, '', vi.fn(), vi.fn());
    await vi.advanceTimersByTimeAsync(2000);
    const pending = recorder.reset();
    await vi.advanceTimersByTimeAsync(400);
    expect(resetDataset).not.toHaveBeenCalled();
    expect(recorder.getActions()).toHaveLength(10);
    finish();
    await pending;
    expect(recorder.getActions()).toEqual([]);
    expect(resetDataset).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(200);
    await recorder.stop();
    expect(appendDatasetFrames).toHaveBeenLastCalledWith('d1', 0, expect.any(Array));
  } finally {
    vi.useRealTimers();
  }
});

it('旧引擎拒绝重置时保留内存动作和缓冲样本，不变成无按键空录制', async () => {
  vi.useFakeTimers();
  try {
    const recorder = startDemoRecording('d', profile, '', vi.fn(), vi.fn());
    await vi.advanceTimersByTimeAsync(600);
    const original = recorder.getActions();
    expect(original).toHaveLength(3);
    vi.mocked(resetDataset).mockRejectedValueOnce(new Error('dataset.save action 必须是 start/append/stop'));
    await expect(recorder.reset()).rejects.toThrow('start/append/stop');
    expect(recorder.getActions()).toEqual(original);
    await vi.advanceTimersByTimeAsync(600);
    expect(recorder.getActions()).toEqual(original);
    await recorder.stop();
    expect(appendDatasetFrames).toHaveBeenLastCalledWith(
      'd1',
      0,
      expect.arrayContaining([expect.objectContaining({ action: original[0] })]),
    );
    expect(vi.mocked(appendDatasetFrames).mock.lastCall?.[2]).toHaveLength(3);
  } finally {
    vi.useRealTimers();
  }
});

it('录制按间隔取帧并分批落盘，停止后返回保存目录', async () => {
  vi.useFakeTimers();
  try {
    const recorder = startDemoRecording(
      'android:a',
      profile,
      '清怪',
      () => undefined,
      () => undefined,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(startDataset).toHaveBeenCalledWith('清怪', expect.stringContaining('W -> Move forward'), 200);
    await vi.advanceTimersByTimeAsync(200 * 11);
    expect(recorder.getActions()).toHaveLength(11); // 已落盘 10 帧 + 缓冲区 1 帧
    const snapshot = recorder.getActions();
    snapshot.length = 0;
    expect(recorder.getActions()).toHaveLength(11);
    const result = await recorder.stop();
    expect(appendDatasetFrames).toHaveBeenCalled();
    const call = vi.mocked(appendDatasetFrames).mock.calls[0];
    if (!call) throw new Error('no batch flushed');
    const [, index, frames] = call;
    expect(index).toBe(0);
    expect(frames[0]?.action).toContain('W');
    expect(result?.dir).toBe('C:/datasets/d1');
    expect(result?.count).toBeGreaterThan(0);
  } finally {
    vi.useRealTimers();
  }
});
