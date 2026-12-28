import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startActionModel, stopActionModel, pauseActionModel, resumeActionModel } from './action-runner';
import { fetchFrame, predictAction, releaseAllInput } from '@/lib/rpc';
import { runKeyboardControl } from './keyboard-control';
import { useDeviceStore } from '@/stores/device.store';
import { useGameProfileStore } from '@/stores/gameProfile.store';
import { useActionModelStore } from '@/stores/actionModel.store';
import { useChatStore } from '@/stores/chat.store';

vi.mock('@/lib/rpc', () => ({ fetchFrame: vi.fn(), predictAction: vi.fn(), releaseAllInput: vi.fn() }));
vi.mock('./action-frame', () => ({
  encodeFrame: vi.fn(() => Promise.resolve({ base64: 'image', dataUrl: 'image', width: 480, height: 216 })),
}));
vi.mock('./keyboard-control', () => ({ runKeyboardControl: vi.fn() }));
vi.mock('./camera', () => ({ cameraLook: vi.fn(), cameraPointerFree: vi.fn(() => true) }));
const action = '<|action_start|>0 0 0 ; W ; W ; W ; W ; W ; W<|action_end|>';
async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(async () => {
  stopActionModel();
  await flush();
  vi.resetAllMocks();
  useDeviceStore.setState({
    activeId: 'android:a',
    devices: [
      {
        id: 'android:a',
        name: 'Android',
        uri: 'android:a',
        kind: 'android',
        status: 'connected',
        resolution: [720, 1280],
        fps: 30,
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
        joystick: { centerX: 0.2, centerY: 0.7, radius: 0.1 },
        buttons: [],
      },
    ],
  });
  useActionModelStore.setState({ running: false, paused: false, error: null });
  vi.mocked(fetchFrame).mockResolvedValue(new ArrayBuffer(1));
  vi.mocked(releaseAllInput).mockResolvedValue({ ok: true });
});
afterEach(async () => {
  stopActionModel();
  await flush();
});

it('只读权限不能启动操作模型，运行中切到只读会停止', async () => {
  vi.mocked(predictAction).mockReturnValue(new Promise(() => undefined));
  useChatStore.setState({ permission: 'readonly' });
  startActionModel();
  expect(useActionModelStore.getState().running).toBe(false);
  expect(useActionModelStore.getState().error).toContain('只读');

  useChatStore.setState({ permission: 'full' });
  startActionModel();
  await flush();
  expect(useActionModelStore.getState().running).toBe(true);
  useChatStore.setState({ permission: 'readonly' });
  await flush();
  expect(useActionModelStore.getState().running).toBe(false);
  expect(useActionModelStore.getState().error).toContain('只读');
  useChatStore.setState({ permission: 'full' });
});

it('repeated start clicks create exactly one run loop', async () => {
  vi.mocked(predictAction).mockReturnValue(new Promise(() => undefined));
  startActionModel();
  startActionModel();
  startActionModel();
  await flush();
  expect(predictAction).toHaveBeenCalledTimes(1);
  expect(useActionModelStore.getState().running).toBe(true);
});

it('a start during the release barrier waits and runs exactly once (latest click wins)', async () => {
  const release = deferred<{ ok: boolean }>();
  vi.mocked(predictAction).mockReturnValue(new Promise(() => undefined));
  vi.mocked(releaseAllInput).mockReturnValueOnce(release.promise).mockResolvedValue({ ok: true });
  stopActionModel();
  await flush();
  startActionModel();
  startActionModel();
  release.resolve({ ok: true });
  await flush();
  expect(useActionModelStore.getState().running).toBe(true);
  expect(predictAction).toHaveBeenCalledTimes(1);
});

it('stop cancels a start deferred behind the release barrier', async () => {
  const release = deferred<{ ok: boolean }>();
  vi.mocked(releaseAllInput).mockReturnValueOnce(release.promise).mockResolvedValue({ ok: true });
  stopActionModel();
  await flush();
  startActionModel();
  stopActionModel();
  release.resolve({ ok: true });
  await flush();
  expect(useActionModelStore.getState().running).toBe(false);
  expect(predictAction).not.toHaveBeenCalled();
});

it('stop during inference discards the late W prediction', async () => {
  const pending = deferred<{ content: string }>();
  vi.mocked(predictAction).mockReturnValue(pending.promise);
  startActionModel();
  await flush();
  stopActionModel();
  await flush();
  pending.resolve({ content: action });
  await flush();
  expect(runKeyboardControl).not.toHaveBeenCalled();
  expect(releaseAllInput).toHaveBeenCalledWith('android:a');
});

it('stop drains a pending owner cleanup before final release on the original device', async () => {
  const cleanup = deferred<string>();
  const inference = deferred<{ content: string }>();
  vi.mocked(predictAction).mockResolvedValueOnce({ content: action }).mockReturnValue(inference.promise);
  let signal: AbortSignal | undefined;
  vi.mocked(runKeyboardControl).mockImplementation((_args, incoming) => {
    signal = incoming;
    return cleanup.promise;
  });
  startActionModel();
  await flush();
  expect(runKeyboardControl).toHaveBeenCalledTimes(1);
  useDeviceStore.setState({ activeId: 'android:b' });
  stopActionModel();
  await flush();
  expect(signal?.aborted).toBe(true);
  expect(releaseAllInput).toHaveBeenCalledTimes(1);
  expect(releaseAllInput).toHaveBeenLastCalledWith('android:a');
  cleanup.resolve('done');
  await flush();
  expect(releaseAllInput).toHaveBeenCalledTimes(2);
  expect(releaseAllInput).toHaveBeenLastCalledWith('android:a');
  inference.resolve({ content: action });
  await flush();
  expect(runKeyboardControl).toHaveBeenCalledTimes(1);
});

it('pause followed by quick resume still discards pre-pause inference', async () => {
  const pending = deferred<{ content: string }>();
  const next = deferred<{ content: string }>();
  vi.mocked(predictAction).mockReturnValueOnce(pending.promise).mockReturnValue(next.promise);
  startActionModel();
  await flush();
  pauseActionModel();
  resumeActionModel();
  await flush();
  pending.resolve({ content: action });
  await flush();
  expect(runKeyboardControl).not.toHaveBeenCalled();
  stopActionModel();
  next.resolve({ content: action });
  await flush();
});

it('identical W predictions keep one hold, and stop aborts that hold', async () => {
  const next = deferred<{ content: string }>();
  const hold = deferred<string>();
  vi.mocked(predictAction)
    .mockResolvedValueOnce({ content: action })
    .mockResolvedValueOnce({ content: action })
    .mockReturnValue(next.promise);
  let signal: AbortSignal | undefined;
  vi.mocked(runKeyboardControl).mockImplementation((_args, incoming) => {
    signal = incoming;
    return hold.promise;
  });
  startActionModel();
  await flush();
  expect(predictAction).toHaveBeenCalledTimes(3);
  expect(runKeyboardControl).toHaveBeenCalledTimes(1);
  stopActionModel();
  expect(signal?.aborted).toBe(true);
  hold.resolve('released');
  next.resolve({ content: action });
  await flush();
  expect(runKeyboardControl).toHaveBeenCalledTimes(1);
});

it('window blur cancellation pauses the producer without reporting input failure', async () => {
  const pending = deferred<{ content: string }>();
  vi.mocked(predictAction).mockResolvedValueOnce({ content: action }).mockReturnValue(pending.promise);
  vi.mocked(runKeyboardControl).mockRejectedValue(new Error('keyboard_control cancelled: window blurred'));
  startActionModel();
  await flush();
  expect(useActionModelStore.getState().paused).toBe(true);
  expect(useActionModelStore.getState().error).toBeNull();
  expect(releaseAllInput).toHaveBeenCalledWith('android:a');
  pending.resolve({ content: action });
  await flush();
  expect(runKeyboardControl).toHaveBeenCalledTimes(1);
});

it('a real cleanup failure containing a blur cancellation remains visible', async () => {
  const pending = deferred<{ content: string }>();
  vi.mocked(predictAction).mockResolvedValueOnce({ content: action }).mockReturnValue(pending.promise);
  vi.mocked(runKeyboardControl).mockRejectedValue(
    new Error(
      'keyboard_control cleanup failed: release returned false; keyboard_control cancelled: window blurred',
    ),
  );
  startActionModel();
  await flush();
  expect(useActionModelStore.getState().error).toContain('cleanup failed');
  stopActionModel();
  pending.resolve({ content: action });
  await flush();
});

it('release failure is visible rather than silently reporting success', async () => {
  vi.mocked(releaseAllInput).mockRejectedValue(new Error('unknown device.release'));
  stopActionModel();
  await flush();
  expect(useActionModelStore.getState().error).toContain('unknown device.release');
});
