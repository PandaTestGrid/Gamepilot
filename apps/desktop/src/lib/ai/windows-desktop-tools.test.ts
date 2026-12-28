import { beforeEach, describe, expect, it, vi } from 'vitest';

import { executeToolCall, type ToolCall } from '@/lib/ai/agent-tools';
import { useDeviceStore } from '@/stores/device.store';

const mocks = vi.hoisted(() => ({
  frame: vi.fn(),
  snapshot: vi.fn(),
  tap: vi.fn(),
}));

vi.mock('@/lib/rpc', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchFrameDataUrl: mocks.frame,
  deviceUiSnapshot: mocks.snapshot,
  deviceTap: mocks.tap,
}));

const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({
  id: name,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});
const control = { interactive: true, x: 0.5, y: 0.25, width: 0.2, height: 0.1 };

beforeEach(() => {
  vi.clearAllMocks();
  useDeviceStore.setState({
    activeId: 'windows:1',
    devices: [
      {
        id: 'windows:1',
        name: '飞书',
        uri: 'Windows:///?hwnd=1&post=sync',
        kind: 'windows',
        status: 'connected',
        resolution: [976, 623],
        fps: 10,
      },
    ],
  });
  mocks.frame.mockResolvedValue('data:image/jpeg;base64,AAAA');
  mocks.tap.mockResolvedValue({ ok: true });
});

describe('Windows 桌面 AI 工具', () => {
  it('analyze_screen 把真实 UIA 控件和归一化坐标交给模型', async () => {
    mocks.snapshot.mockResolvedValue({
      supported: true,
      strategy: 'uia',
      elements: [{ role: 'button', name: '发送', id: 'send', ...control }],
    });

    const result = await executeToolCall(call('analyze_screen'), 'readonly');
    const body = JSON.parse(result.content) as {
      windowsUi: { elements: Array<{ name: string; x: number; y: number }> };
    };
    expect(body.windowsUi.elements[0]).toMatchObject({ name: '发送', x: 0.5, y: 0.25 });
    expect(result.detail).toContain('1 个 UIA 控件');
  });

  it('tap_and_verify 用 UIA 状态变化验证，不被动画像素误报', async () => {
    mocks.snapshot
      .mockResolvedValueOnce({ supported: true, elements: [{ role: 'button', name: '发送' }] })
      .mockResolvedValueOnce({ supported: true, elements: [{ role: 'button', name: '发送' }] });
    mocks.frame
      .mockResolvedValueOnce('data:image/jpeg;base64,AAAA')
      .mockResolvedValueOnce('data:image/jpeg;base64,BBBB');

    const result = await executeToolCall(call('tap_and_verify', { x: 0.5, y: 0.5, waitMs: 200 }), 'control');
    const body = JSON.parse(result.content) as {
      changed: boolean;
      frameChanged: boolean;
      uiChanged: boolean;
    };
    expect(body).toMatchObject({ changed: false, frameChanged: true, uiChanged: false });
    expect(result.detail).toBe('无可信变化');
  });

  it('tap_screen 把右键按钮传给 Windows 设备输入', async () => {
    await executeToolCall(call('tap_screen', { x: 0.3, y: 0.4, button: 'right' }), 'control');

    expect(mocks.tap).toHaveBeenCalledWith('windows:1', 0.3, 0.4, undefined, 'right');
  });
});
