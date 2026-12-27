import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useDeviceStore } from '@/stores/device.store';
import { useChatStore } from '@/stores/chat.store';
import { useDryRunStore } from '@/stores/dryRun.store';
import { LiveTaskRunner } from './live-task-runner';

const mocks = vi.hoisted(() => ({
  held: vi.fn(), acquire: vi.fn(), release: vi.fn(),
}));
vi.mock('@/lib/rpc', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  deviceHeldKeys: mocks.held,
}));
vi.mock('./input-guard', () => ({ acquireDeviceInput: mocks.acquire, releaseDeviceInput: mocks.release }));

let runner: LiveTaskRunner;
const invoke = (name: string, args = {}) => runner.run(name, name, JSON.stringify(args), '按键');

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  mocks.acquire.mockResolvedValue(undefined);
  mocks.release.mockResolvedValue(undefined);
  mocks.held.mockResolvedValue({ heldKeys: ['w'] });
  useChatStore.setState({ busy: false, permission: 'full' });
  useDryRunStore.setState({ enabled: false });
  useDeviceStore.setState({
    activeId: 'windows:1',
    devices: [{ id: 'windows:1', kind: 'windows', name: 'game', status: 'connected', uri: 'Windows:///?hwnd=1',
      resolution: [1920, 1080], fps: 20 }],
  });
  runner = new LiveTaskRunner(vi.fn());
});

afterEach(() => {
  runner.stop();
  vi.useRealTimers();
});

describe('持续按键租约', () => {
  it('持续 30 秒只发送一次 DOWN，之后每秒续租，release_all 结束续租', async () => {
    await invoke('key_down', { key: 'w' });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(mocks.held.mock.calls.filter((call) => call[2] === 'down')).toHaveLength(1);
    expect(mocks.held.mock.calls.filter((call) => call[2] === 'heartbeat')).toHaveLength(30);
    expect(mocks.release).not.toHaveBeenCalled();
    expect(JSON.parse(await invoke('get_input_state'))).toMatchObject({ heldKeys: ['w'] });
    await invoke('release_all');
    await vi.advanceTimersByTimeAsync(2000);
    expect(mocks.held).toHaveBeenCalledTimes(31);
    expect(mocks.release).toHaveBeenCalledOnce();
    expect(runner.heldLabel).toBeNull();
  });

  it('连续收到的追加指令不撤销尚在执行的 DOWN，换方向复用一个所有者', async () => {
    mocks.held.mockResolvedValueOnce({ heldKeys: ['w'] }).mockResolvedValueOnce({ heldKeys: ['w', 'a'] })
      .mockResolvedValueOnce({ heldKeys: ['d', 'shift'] });
    await Promise.all([invoke('key_down', { key: 'w' }), invoke('key_down', { key: 'a' })]);
    expect(runner.heldLabel).toBe('按住 W + A');
    await invoke('set_held_keys', { keys: 'd+shift' });
    expect(runner.heldLabel).toBe('按住 D + SHIFT');
    expect(mocks.acquire).toHaveBeenCalledOnce();
    expect(mocks.release).not.toHaveBeenCalled();
  });

  it('续租失败时清空状态，不自行重新按下', async () => {
    await invoke('key_down', { key: 'w' });
    mocks.held.mockRejectedValueOnce(new Error('焦点丢失'));
    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.release).toHaveBeenCalledOnce();
    expect(runner.heldLabel).toBeNull();
    expect(mocks.held).toHaveBeenCalledTimes(2);
  });

  it('只读和演练不触发真实输入', async () => {
    useChatStore.setState({ permission: 'readonly' });
    await expect(invoke('key_down', { key: 'w' })).rejects.toThrow('只读');
    useChatStore.setState({ permission: 'full' });
    useDryRunStore.setState({ enabled: true });
    await invoke('key_down', { key: 'w' });
    expect(mocks.acquire).not.toHaveBeenCalled();
    expect(mocks.held).not.toHaveBeenCalled();
  });
});
