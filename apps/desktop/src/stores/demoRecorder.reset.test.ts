import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { startDemoRecording } from '@/lib/ai/demo-recorder';
import { useDemoRecorderStore } from '@/stores/demoRecorder.store';
import { useDeviceStore } from '@/stores/device.store';
import { useGameProfileStore } from '@/stores/gameProfile.store';

vi.mock('@/lib/ai/demo-recorder', () => ({ startDemoRecording: vi.fn() }));
const stop = vi.fn(() => Promise.resolve({ dir: 'old', count: 8 }));
const reset = vi.fn(() => Promise.resolve());

beforeEach(() => {
  vi.clearAllMocks();
  stop.mockResolvedValue({ dir: 'old', count: 8 });
  reset.mockResolvedValue();
  vi.mocked(startDemoRecording).mockReturnValue({
    stop,
    reset,
    pause: vi.fn(),
    resume: vi.fn(),
    getActions: () => [],
  });
  useDemoRecorderStore.setState({ running: false, resetting: false, count: 0, trail: [], error: null });
  useDeviceStore.setState({
    activeId: 'd',
    devices: [
      {
        id: 'd',
        name: 'D',
        uri: 'mock:1',
        kind: 'android',
        status: 'connected',
        resolution: [720, 1280],
        fps: 10,
      },
    ],
  });
  useGameProfileStore.setState({
    activeId: 'p',
    profiles: [
      {
        id: 'p',
        name: 'P',
        packageName: '',
        note: '',
        buttons: [],
        joystick: { centerX: 0.2, centerY: 0.8, radius: 0.1 },
      },
    ],
  });
});

afterEach(async () => {
  await useDemoRecorderStore.getState().stop();
});

it('重置清空当前计数和轨迹并开始新的一段', async () => {
  useDemoRecorderStore.getState().start();
  useDemoRecorderStore.setState({ count: 8, trail: [{ dx: 1, dy: 0 }] });
  await useDemoRecorderStore.getState().reset();
  expect(reset).toHaveBeenCalledOnce();
  expect(stop).not.toHaveBeenCalled();
  expect(startDemoRecording).toHaveBeenCalledOnce();
  expect(useDemoRecorderStore.getState()).toMatchObject({
    running: true,
    resetting: false,
    paused: false,
    count: 0,
    trail: [],
  });
});

it('重置失败保持暂停并显示错误', async () => {
  reset.mockRejectedValueOnce(new Error('磁盘无法清空'));
  useDemoRecorderStore.getState().start();
  await useDemoRecorderStore.getState().reset();
  expect(useDemoRecorderStore.getState()).toMatchObject({
    running: true,
    paused: true,
    resetting: false,
    error: '重置失败：磁盘无法清空',
  });
});

it('旧引擎重置失败给出准确入口并保留原计数和轨迹', async () => {
  reset.mockRejectedValueOnce(new Error('引擎返回错误: dataset.save action 必须是 start/append/stop'));
  useDemoRecorderStore.getState().start();
  useDemoRecorderStore.setState({ count: 8, trail: [{ dx: 1, dy: 0 }], lastAction: 'W' });
  await useDemoRecorderStore.getState().reset();
  expect(useDemoRecorderStore.getState()).toMatchObject({
    running: true,
    paused: true,
    resetting: false,
    count: 8,
    trail: [{ dx: 1, dy: 0 }],
    lastAction: 'W',
    error: '当前引擎不支持重置，请在「工具 → 重启引擎」后重新录制',
  });
});

it('重置期间重复点击不会重复启动，点×之后不重新出现', async () => {
  let finish!: () => void;
  reset.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  useDemoRecorderStore.getState().start();
  const pending = useDemoRecorderStore.getState().reset();
  await useDemoRecorderStore.getState().reset();
  expect(useDemoRecorderStore.getState().resetting).toBe(true);
  await useDemoRecorderStore.getState().stop();
  finish();
  await pending;
  expect(startDemoRecording).toHaveBeenCalledOnce();
  expect(useDemoRecorderStore.getState()).toMatchObject({ running: false, resetting: false });
});
