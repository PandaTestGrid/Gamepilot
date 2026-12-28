import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboardJoystick } from './use-keyboard-joystick';
import { useDeviceStore } from '@/stores/device.store';
import { useGameProfileStore, type GameProfile } from '@/stores/gameProfile.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';

const { touch, send, dispose, mapped } = vi.hoisted(() => ({
  touch: vi.fn(() => Promise.resolve()),
  send: vi.fn(() => Promise.resolve(true)),
  dispose: vi.fn(() => Promise.resolve(true)),
  mapped: {
    down: vi.fn((_key: string) => Promise.resolve()),
    up: vi.fn((_key: string) => Promise.resolve()),
    heartbeat: vi.fn(() => Promise.resolve()),
    release: vi.fn(() => Promise.resolve()),
    dispose: vi.fn(() => Promise.resolve()),
  },
}));
vi.mock('@/lib/rpc', () => ({ deviceTouch: touch }));
vi.mock('@/lib/input/realtime-input', () => ({ createRealtimeInput: () => ({ send, dispose }) }));
vi.mock('@/lib/input/mapped-actions', () => ({ createMappedActions: () => mapped }));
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
describe('joystick lifecycle on android (mapped actions)', () => {
  beforeEach(() => {
    useDeviceStore.setState({ activeId: 'device', devices: [{ id: 'device', name: 'Device', uri: 'device', kind: 'android', status: 'connected', resolution: [720, 1280], fps: 30 }] });
  });
  it('releases a legacy-enabled hold, blocks WASD/arrows while deleted, preserves buttons, and re-adds', async () => {
    const hook = renderHook(() => useKeyboardJoystick());
    key('keydown', 'w');
    await waitFor(() => expect(mapped.down).toHaveBeenCalledWith('w'));
    enabled(false);
    await waitFor(() => expect(mapped.dispose).toHaveBeenCalled());
    expect(useKeyboardMapStore.getState().vector).toEqual({ dx: 0, dy: 0 });
    mapped.down.mockClear(); mapped.up.mockClear();
    for (const value of ['w', 'a', 's', 'd', 'ArrowUp']) {
      expect(key('keydown', value).defaultPrevented).toBe(false);
      key('keyup', value);
    }
    expect(mapped.down).not.toHaveBeenCalled(); expect(touch).not.toHaveBeenCalled();
    key('keydown', 'j');
    await waitFor(() => expect(mapped.down).toHaveBeenCalledWith('j'));
    key('keyup', 'j');
    enabled(true);
    mapped.down.mockClear();
    key('keydown', 'w');
    await waitFor(() => expect(mapped.down).toHaveBeenCalledWith('w'));
    hook.unmount();
  });
});

describe('joystick lifecycle on ios (direct touch)', () => {
  beforeEach(() => {
    useDeviceStore.setState({ activeId: 'device', devices: [{ id: 'device', name: 'Device', uri: 'device', kind: 'ios', status: 'connected', resolution: [720, 1280], fps: 30 }] });
  });
  it('releases a legacy-enabled hold, blocks WASD/arrows while deleted, preserves buttons, and re-adds', async () => {
    const hook = renderHook(() => useKeyboardJoystick());
    key('keydown', 'w');
    await waitFor(() => expect(touch).toHaveBeenCalled());
    enabled(false);
    await waitFor(() => expect(touch).toHaveBeenCalledWith('device', 'up', 0.2, 0.8));
    expect(useKeyboardMapStore.getState().vector).toEqual({ dx: 0, dy: 0 });
    touch.mockClear();
    for (const value of ['w', 'a', 's', 'd', 'ArrowUp']) {
      expect(key('keydown', value).defaultPrevented).toBe(false);
      key('keyup', value);
    }
    expect(touch).not.toHaveBeenCalled();
    key('keydown', 'j');
    await waitFor(() => expect(touch).toHaveBeenCalled());
    key('keyup', 'j');
    enabled(true);
    touch.mockClear();
    key('keydown', 'w');
    await waitFor(() => expect(touch).toHaveBeenCalled());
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
