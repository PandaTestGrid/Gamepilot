import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { hideAiCursor, setAiCursorOwner, showAiCursorForTool, useAiCursor } from '@/lib/window/ai-cursor';
import { useDeviceStore } from '@/stores/device.store';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  point: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@/lib/rpc', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  devicePoint: mocks.point,
}));

beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  mocks.invoke.mockResolvedValue(undefined);
  mocks.point.mockResolvedValue({ x: 320, y: 380 });
  useDeviceStore.setState({
    activeId: 'windows:1',
    devices: [
      {
        id: 'windows:1',
        name: '资源管理器',
        uri: 'Windows:///?hwnd=1',
        kind: 'windows',
        status: 'connected',
        resolution: [976, 623],
        fps: 10,
      },
    ],
  });
});

afterEach(() => {
  setAiCursorOwner('chat', false);
  setAiCursorOwner('duplex', false);
  hideAiCursor();
  delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

describe('桌面 AI 光标', () => {
  it('双工期间保留最后落点，委派结束不隐藏，切换设备清除', async () => {
    setAiCursorOwner('duplex', true);
    expect(useAiCursor.getState().cursor).toMatchObject({ action: 'idle', x: 0.5, y: 0.5 });
    setAiCursorOwner('chat', true);
    await showAiCursorForTool('tap_screen', { x: 0.3, y: 0.7 });
    setAiCursorOwner('chat', false);
    expect(useAiCursor.getState().cursor).toMatchObject({ x: 0.3, y: 0.7 });
    expect(mocks.invoke).not.toHaveBeenCalledWith('ai_cursor_hide');
    useDeviceStore.setState({ activeId: 'android:2' });
    expect(useAiCursor.getState().cursor).toBeNull();
    expect(mocks.invoke).toHaveBeenCalledWith('ai_cursor_hide');
  });

  it('停止后迟到的坐标映射不会重新唤起光标', async () => {
    setAiCursorOwner('duplex', true);
    const pending = showAiCursorForTool('tap_screen', { x: 0.4, y: 0.6 });
    setAiCursorOwner('duplex', false);
    await pending;
    expect(useAiCursor.getState().cursor).toBeNull();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledWith('ai_cursor_hide');
  });

  it('右键点击在目标屏幕坐标显示独立光标', async () => {
    await showAiCursorForTool('tap_screen', { x: 0.25, y: 0.5, button: 'right' });

    expect(mocks.point).toHaveBeenCalledWith('windows:1', 0.25, 0.5);
    expect(mocks.invoke).toHaveBeenCalledWith('ai_cursor_show', {
      x: 320,
      y: 380,
      action: 'right_click',
      label: '右键',
    });
  });

  it('后续键盘和输入动作沿用最后一次 AI 光标位置', async () => {
    await showAiCursorForTool('tap_screen', { x: 0.25, y: 0.5 });
    await showAiCursorForTool('press_key', { key: 'enter' });
    await showAiCursorForTool('type_text', { text: 'hello' });

    expect(mocks.point).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenNthCalledWith(
      2,
      'ai_cursor_show',
      expect.objectContaining({ x: 320, y: 380, action: 'key', label: '按键' }),
    );
    expect(mocks.invoke).toHaveBeenNthCalledWith(
      3,
      'ai_cursor_show',
      expect.objectContaining({ x: 320, y: 380, action: 'type', label: '输入' }),
    );
  });

  it('取消时隐藏叠加层', () => {
    hideAiCursor();
    expect(mocks.invoke).toHaveBeenCalledWith('ai_cursor_hide');
  });
});
