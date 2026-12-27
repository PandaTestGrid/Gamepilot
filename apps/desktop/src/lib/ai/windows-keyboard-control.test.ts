import { beforeEach, describe, expect, it, vi } from 'vitest';

import { runWindowsKeyboardControl } from '@/lib/ai/windows-keyboard-control';
import { useDeviceStore } from '@/stores/device.store';

const mocks = vi.hoisted(() => ({
  keyboard: vi.fn(),
  release: vi.fn(),
}));

vi.mock('@/lib/rpc', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  deviceKeyboard: mocks.keyboard,
  releaseAgentControl: mocks.release,
}));

const OWNER = 'agent:00000000-0000-4000-8000-000000000001';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.keyboard.mockResolvedValue({ ok: true });
  mocks.release.mockResolvedValue({ ok: true });
  useDeviceStore.setState({
    activeId: 'windows:1',
    devices: [
      {
        id: 'windows:1',
        name: '资源管理器',
        uri: 'Windows:///?hwnd=1&post=hybrid&strategy=uia',
        kind: 'windows',
        status: 'connected',
        resolution: [976, 623],
        fps: 10,
      },
    ],
  });
});

describe('Windows 通用键盘事件', () => {
  it('原样发送任意按下、等待和释放事件', async () => {
    const events = [
      { atMs: 0, phase: 'down' as const, key: 'Win' },
      { atMs: 40, phase: 'down' as const, keycode: 69 },
      { atMs: 80, phase: 'up' as const, keycode: 69 },
      { atMs: 120, phase: 'up' as const, key: 'Win' },
    ];

    const result = await runWindowsKeyboardControl(
      { mode: 'native', events },
      undefined,
      { owner: OWNER },
    );

    expect(mocks.keyboard).toHaveBeenCalledWith('windows:1', events, OWNER);
    expect(JSON.parse(result)).toEqual({ mode: 'native', device: 'windows:1', eventsExecuted: 4 });
  });

  it('Windows 拒绝 Android 映射模式', async () => {
    await expect(
      runWindowsKeyboardControl({ mode: 'mapped', events: [{ atMs: 0, phase: 'down', key: 'w' }] }),
    ).rejects.toThrow('mode=native');
    expect(mocks.keyboard).not.toHaveBeenCalled();
  });

  it('取消时立即释放引擎输入 owner，让按住中的键自动抬起', async () => {
    let resolveRpc!: (value: unknown) => void;
    mocks.keyboard.mockReturnValue(
      new Promise((resolve) => {
        resolveRpc = resolve;
      }),
    );
    const controller = new AbortController();
    const pending = runWindowsKeyboardControl(
      {
        mode: 'native',
        events: [
          { atMs: 0, phase: 'down', key: 'Ctrl' },
          { atMs: 1_000, phase: 'up', key: 'Ctrl' },
        ],
      },
      controller.signal,
      { owner: OWNER },
    );

    controller.abort();
    await vi.waitFor(() => expect(mocks.release).toHaveBeenCalledWith('windows:1', OWNER));
    resolveRpc({ ok: true });
    await pending;
  });
});
