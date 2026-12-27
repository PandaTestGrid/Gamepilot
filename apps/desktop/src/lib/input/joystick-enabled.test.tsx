import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboardJoystick } from './use-keyboard-joystick';
import { useDeviceStore } from '@/stores/device.store';
import { useGameProfileStore, type GameProfile } from '@/stores/gameProfile.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';

const { touch, send, dispose } = vi.hoisted(() => ({
  touch: vi.fn(() => Promise.resolve()),
  send: vi.fn(() => Promise.resolve(true)),
  dispose: vi.fn(() => Promise.resolve(true)),
}));
vi.mock('@/lib/rpc', () => ({ deviceTouch: touch }));
vi.mock('@/lib/input/realtime-input', () => ({ createRealtimeInput: () => ({ send, dispose }) }));
const profile: GameProfile = {
  id: 'game', name: 'Game', packageName: '', note: '',
  joystick: { centerX: 0.2, centerY: 0.8, radius: 0.1 },
  buttons: [{ key: 'j', label: 'Fire', x: 0.8, y: 0.6 }],
};
function key(phase: 'keydown' | 'keyup', value: string): KeyboardEvent {
  const event = new KeyboardEvent(phase, { key: value, cancelable: true });
  act(() => { window.dispatchEvent(event); });
  return event;
}
function enabled(value: boolean): void {
  act(() => {
    useGameProfileStore.getState().update(profile.id, {
      joystick: { ...profile.joystick, enabled: value },
    });
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  useGameProfileStore.setState({ profiles: [profile], activeId: profile.id });
  useKeyboardMapStore.setState({ enabled: true, editing: false, center: { x: 0.2, y: 0.8 }, radius: 0.1, vector: { dx: 0, dy: 0 }, pressedKeys: [] });
});
describe.each(['ios', 'android'] as const)('joystick lifecycle on %s', (kind) => {
  beforeEach(() => {
    useDeviceStore.setState({ activeId: 'device', devices: [{ id: 'device', name: 'Device', uri: 'device', kind, status: 'connected', resolution: [720, 1280], fps: 30 }] });
  });
  it('releases a legacy-enabled hold, blocks WASD/arrows while deleted, preserves buttons, and re-adds', async () => {
    const hook = renderHook(() => useKeyboardJoystick());
    key('keydown', 'w');
    await waitFor(() => expect(kind === 'android' ? send : touch).toHaveBeenCalled());
    enabled(false);
    await waitFor(() => {
      if (kind === 'android') expect(dispose).toHaveBeenCalled();
      else expect(touch).toHaveBeenCalledWith('device', 'up', 0.2, 0.8);
    });
    expect(useKeyboardMapStore.getState().vector).toEqual({ dx: 0, dy: 0 });
    send.mockClear(); touch.mockClear();
    for (const value of ['w', 'a', 's', 'd', 'ArrowUp']) {
      expect(key('keydown', value).defaultPrevented).toBe(false);
      key('keyup', value);
    }
    expect(send).not.toHaveBeenCalled(); expect(touch).not.toHaveBeenCalled();
    key('keydown', 'j');
    await waitFor(() => expect(kind === 'android' ? send : touch).toHaveBeenCalled());
    key('keyup', 'j');
    enabled(true);
    send.mockClear(); touch.mockClear();
    key('keydown', 'w');
    await waitFor(() => expect(kind === 'android' ? send : touch).toHaveBeenCalled());
    hook.unmount();
  });
});

describe('PC 本机窗口不参与键盘映射', () => {
  it('kind=windows：即使映射开着也不吃键、不发 touch、不更新摇杆向量', async () => {
    useDeviceStore.setState({
      activeId: 'win',
      devices: [{ id: 'win', name: 'Code.exe', uri: 'Windows:///?hwnd=1', kind: 'windows', status: 'connected', resolution: [1920, 1032], fps: 30 }],
    });
    renderHook(() => useKeyboardJoystick());
    for (const value of ['w', 'a', 's', 'd', 'j']) {
      expect(key('keydown', value).defaultPrevented).toBe(false);
      key('keyup', value);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(send).not.toHaveBeenCalled();
    expect(touch).not.toHaveBeenCalled();
    expect(useKeyboardMapStore.getState().vector).toEqual({ dx: 0, dy: 0 });
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual([]);
  });
});