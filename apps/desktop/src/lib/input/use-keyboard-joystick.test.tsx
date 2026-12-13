/** 键盘映射轮盘：W/A/S/D 组合 → 虚拟摇杆 down/move/up。 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useKeyboardJoystick } from '@/lib/input/use-keyboard-joystick';
import { isMovementKey, mappingKeyLabel, normalizeMappingKey } from '@/lib/input/keyboard-mapping-keys';
import { deviceTap, deviceTouch } from '@/lib/rpc';
import { createRealtimeInput } from '@/lib/input/realtime-input';
import { createMappedActions } from '@/lib/input/mapped-actions';
import { useSessionStore } from '@/stores/session.store';
import type * as Rpc from '@/lib/rpc';
import { useDeviceStore } from '@/stores/device.store';
import { useGameProfileStore, type KeyBinding } from '@/stores/gameProfile.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';
import { useTargetScreenEditStore } from '@/stores/targetScreenEdit.store';

vi.mock('@/lib/rpc', async (importOriginal) => {
  const actual = await importOriginal<typeof Rpc>();
  return {
    ...actual,
    deviceTouch: vi.fn(() => Promise.resolve(undefined)),
    deviceTap: vi.fn(() => Promise.resolve(undefined)),
  };
});

vi.mock('@/lib/input/realtime-input', () => ({ createRealtimeInput: vi.fn() }));
vi.mock('@/lib/input/mapped-actions', () => ({ createMappedActions: vi.fn() }));

function mockActions() {
  return {
    down: vi.fn<(key: string) => Promise<void>>().mockResolvedValue(undefined),
    up: vi.fn<(key: string) => Promise<void>>().mockResolvedValue(undefined),
    heartbeat: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    release: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    dispose: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  };
}

const createActions = vi.mocked(createMappedActions);
const createInput = vi.mocked(createRealtimeInput);
const touch = vi.mocked(deviceTouch);
const tap = vi.mocked(deviceTap);
const DEVICE = 'dev-1';

function setBindings(buttons: readonly KeyBinding[]): void {
  useGameProfileStore.setState({
    activeId: 'test-profile',
    profiles: [
      {
        id: 'test-profile',
        name: 'Test',
        packageName: '',
        note: '',
        joystick: { centerX: 0.18, centerY: 0.8, radius: 0.1 },
        buttons,
      },
    ],
  });
}

function key(type: 'keydown' | 'keyup', value: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent(type, { key: value, cancelable: true, ...init });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

function deferred(): { promise: Promise<unknown>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<unknown>((done) => {
    resolve = () => done(undefined);
  });
  return { promise, resolve };
}

describe('键盘映射轮盘', () => {
  beforeEach(() => {
    useTargetScreenEditStore.getState().setEditing(null);
    touch.mockReset().mockResolvedValue(undefined);
    tap.mockReset().mockResolvedValue(undefined);
    useGameProfileStore.setState({ profiles: [], activeId: null });
    useDeviceStore.setState({
      activeId: DEVICE,
      devices: [
        {
          id: DEVICE,
          name: 'Pixel',
          uri: 'adb:1',
          kind: 'windows',
          status: 'connected',
          resolution: [1080, 1920],
          fps: 60,
        },
      ],
    });
    useKeyboardMapStore.setState({
      enabled: true,
      editing: false,
      center: { x: 0.18, y: 0.8 },
      radius: 0.1,
      vector: { dx: 0, dy: 0 },
      pressedKeys: [],
    });
  });

  it('target editing releases held movement, stays device scoped, and restores manual input', async () => {
    renderHook(() => useKeyboardJoystick());
    act(() => { useTargetScreenEditStore.getState().setEditing('other'); });
    key('keydown', 'w');
    await waitFor(() => expect(touch).toHaveBeenCalledWith(DEVICE, 'down', 0.18, 0.8));
    let cleanup!: () => void;
    act(() => { cleanup = useTargetScreenEditStore.getState().setEditing(DEVICE); });
    await waitFor(() => expect(touch).toHaveBeenCalledWith(DEVICE, 'up', 0.18, 0.8));
    touch.mockClear();
    key('keydown', 'd');
    key('keyup', 'w');
    expect(touch).not.toHaveBeenCalled();
    expect(useKeyboardMapStore.getState().vector).toEqual({ dx: 0, dy: 0 });
    act(() => cleanup());
    key('keydown', 'w');
    await waitFor(() => expect(touch).toHaveBeenCalledWith(DEVICE, 'down', 0.18, 0.8));
  });

  it('按住 W 推摇杆，再按 D 变斜向，松开全部才抬手', async () => {
    renderHook(() => useKeyboardJoystick());

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w' }));
    });
    await waitFor(() => expect(touch).toHaveBeenCalledWith(DEVICE, 'down', 0.18, 0.8));
    await waitFor(() => {
      const move = touch.mock.calls.find((call) => call[1] === 'move');
      expect(move?.[2]).toBeCloseTo(0.18);
      expect(move?.[3]).toBeCloseTo(0.7);
    });

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));
    });
    await waitFor(() => {
      const moves = touch.mock.calls.filter((call) => call[1] === 'move');
      const last = moves.at(-1);
      expect(last?.[2]).toBeCloseTo(0.18 + 0.1 / Math.sqrt(2));
      expect(last?.[3]).toBeCloseTo(0.8 - 0.1 / Math.sqrt(2));
    });

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'w' }));
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'd' }));
    });
    await waitFor(() => expect(touch).toHaveBeenCalledWith(DEVICE, 'up', 0.18, 0.8));
  });

  it.each(['unmount', 'editing', 'disabled', 'device', 'profile', 'blur', 'hidden'])(
    '%s releases hold and joystick contacts on their original device',
    async (reason) => {
      setBindings([{ key: 'j', label: 'Attack', x: 0.7, y: 0.6 }]);
      const hook = renderHook(() => useKeyboardJoystick());
      key('keydown', 'j');
      key('keydown', 'w');
      await waitFor(() => expect(touch.mock.calls.filter((call) => call[1] === 'down')).toHaveLength(1));
      act(() => {
        if (reason === 'unmount') hook.unmount();
        if (reason === 'editing') useKeyboardMapStore.setState({ editing: true });
        if (reason === 'disabled') useKeyboardMapStore.setState({ enabled: false });
        if (reason === 'device') useDeviceStore.setState({ activeId: 'dev-2' });
        if (reason === 'profile') useGameProfileStore.setState({ activeId: null });
        if (reason === 'blur') window.dispatchEvent(new Event('blur'));
        if (reason === 'hidden') {
          vi.spyOn(document, 'hidden', 'get').mockReturnValueOnce(true);
          document.dispatchEvent(new Event('visibilitychange'));
        }
      });
      await waitFor(() => {
        expect(touch).toHaveBeenCalledWith(DEVICE, 'up', 0.7, 0.6);
        expect(touch).not.toHaveBeenCalledWith(DEVICE, 'down', 0.18, 0.8);
      });
      expect(useKeyboardMapStore.getState().vector).toEqual({ dx: 0, dy: 0 });
      expect(useKeyboardMapStore.getState().pressedKeys).toEqual([]);
      key('keyup', 'j');
      hook.unmount();
      await act(async () => {
        await Promise.resolve();
      });
      expect(touch.mock.calls.filter((call) => call[1] === 'up')).toHaveLength(1);
    },
  );

  it('does not send a stale move after release while down is pending', async () => {
    const pending = deferred();
    touch.mockImplementationOnce(() => pending.promise);
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'w');
    await waitFor(() => expect(touch).toHaveBeenCalledWith(DEVICE, 'down', 0.18, 0.8));
    key('keyup', 'w');
    expect(touch.mock.calls.map((call) => call[1])).toEqual(['down']);
    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    await waitFor(() => expect(touch.mock.calls.map((call) => call[1])).toEqual(['down', 'up']));
  });

  it('coalesces pending directions into the latest move after down', async () => {
    const pending = deferred();
    touch.mockImplementationOnce(() => pending.promise);
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'w');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(1));
    key('keydown', 'd');
    key('keyup', 'w');
    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(2));
    expect(touch.mock.calls[1]?.[1]).toBe('move');
    expect(touch.mock.calls[1]?.[2]).toBeCloseTo(0.28);
    expect(touch.mock.calls[1]?.[3]).toBeCloseTo(0.8);
  });

  it('orders old-device release before restarting a pending contact', async () => {
    const pending = deferred();
    touch.mockImplementationOnce(() => pending.promise);
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'w');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(1));
    act(() => {
      useKeyboardMapStore.setState({ editing: true });
    });
    act(() => {
      useKeyboardMapStore.setState({ editing: false });
    });
    key('keydown', 'd');
    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(4));
    expect(touch.mock.calls.map((call) => call[1])).toEqual(['down', 'up', 'down', 'move']);
    expect(touch.mock.calls[3]?.[2]).toBeCloseTo(0.28);
  });

  it('releases pending holds on unmount and survives a rejected down', async () => {
    const pending = deferred();
    setBindings([{ key: 'j', label: '', x: 0.7, y: 0.6 }]);
    touch.mockImplementationOnce(() => pending.promise);
    const hook = renderHook(() => useKeyboardJoystick());
    key('keydown', 'j');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(1));
    hook.unmount();
    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    await waitFor(() => expect(touch.mock.calls.map((call) => call[1])).toEqual(['down', 'up']));

    touch.mockReset().mockResolvedValue(undefined).mockRejectedValueOnce(new Error('offline'));
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'w');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(1));
    key('keyup', 'w');
    await waitFor(() => expect(touch.mock.calls.map((call) => call[1])).toEqual(['down', 'up']));
  });

  it.each(['Space', 'Shift', 'Ctrl', 'Alt', 'Tab', ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`)])(
    'presses %s bindings with the physical key and releases on keyup',
    async (bindingKey) => {
      setBindings([{ key: bindingKey, label: '', x: 0.7, y: 0.6 }]);
      renderHook(() => useKeyboardJoystick());
      const eventKey = bindingKey === 'Space' ? ' ' : bindingKey === 'Ctrl' ? 'Control' : bindingKey;
      expect(key('keydown', eventKey).defaultPrevented).toBe(true);
      key('keydown', eventKey, { repeat: true });
      key('keydown', eventKey);
      await waitFor(() => expect(touch).toHaveBeenCalledExactlyOnceWith(DEVICE, 'down', 0.7, 0.6));
      expect(tap).not.toHaveBeenCalled();
      key('keyup', eventKey);
      await waitFor(() => expect(touch).toHaveBeenLastCalledWith(DEVICE, 'up', 0.7, 0.6));
      expect(touch).toHaveBeenCalledTimes(2);
    },
  );

  it('lets a button press take the single touch slot from the joystick and gives it back on release', async () => {
    const calls: string[] = [];
    touch.mockImplementation((_device, phase) => {
      calls.push(phase);
      return Promise.resolve(undefined);
    });
    setBindings([{ key: 'j', label: '', x: 0.7, y: 0.6 }]);
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'w');
    await waitFor(() => expect(calls).toEqual(['down', 'move']));
    key('keydown', 'j');
    await waitFor(() => expect(calls).toEqual(['down', 'move', 'up', 'down']));
    expect(touch.mock.calls.at(-1)).toEqual([DEVICE, 'down', 0.7, 0.6]);
    key('keydown', 'd');
    key('keyup', 'w');
    expect(calls).toEqual(['down', 'move', 'up', 'down']);
    key('keyup', 'j');
    await waitFor(() => expect(calls).toEqual(['down', 'move', 'up', 'down', 'up', 'down', 'move']));
    expect(touch.mock.calls.at(-1)?.[2]).toBeCloseTo(0.28);
    expect(touch.mock.calls.at(-1)?.[3]).toBeCloseTo(0.8);
  });

  it('does not resume the joystick when the movement key is released while a button is held', async () => {
    setBindings([{ key: 'j', label: '', x: 0.7, y: 0.6 }]);
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'w');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(2));
    key('keydown', 'j');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(4));
    key('keyup', 'w');
    expect(touch).toHaveBeenCalledTimes(4);
    key('keyup', 'j');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(5));
    expect(touch.mock.calls.map((call) => call[1])).toEqual(['down', 'move', 'up', 'down', 'up']);
  });

  it('lets a hold take over W then resumes the joystick on release', async () => {
    setBindings([{ key: 'j', label: '', x: 0.7, y: 0.6 }]);
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'w');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(2));
    key('keydown', 'j');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(4));
    expect(touch.mock.calls.map((call) => call[1])).toEqual(['down', 'move', 'up', 'down']);
    expect(touch.mock.calls[3]).toEqual([DEVICE, 'down', 0.7, 0.6]);
    key('keydown', 'd');
    key('keyup', 'w');
    expect(touch).toHaveBeenCalledTimes(4);
    key('keyup', 'j');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(7));
    expect(touch.mock.calls.slice(4).map((call) => call[1])).toEqual(['up', 'down', 'move']);
    expect(touch.mock.calls.at(-1)?.[2]).toBeCloseTo(0.28);
  });

  it('uses newest hold first and restores previous hold before the joystick', async () => {
    setBindings([
      { key: 'j', label: '', x: 0.7, y: 0.6 },
      { key: 'k', label: '', x: 0.8, y: 0.5 },
    ]);
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'w');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(2));
    key('keydown', 'j');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(4));
    key('keydown', 'k');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(6));
    key('keyup', 'k');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(8));
    key('keyup', 'j');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(11));
    expect(touch.mock.calls).toEqual([
      [DEVICE, 'down', 0.18, 0.8],
      [DEVICE, 'move', 0.18, expect.closeTo(0.7)],
      [DEVICE, 'up', 0.18, 0.8],
      [DEVICE, 'down', 0.7, 0.6],
      [DEVICE, 'up', 0.7, 0.6],
      [DEVICE, 'down', 0.8, 0.5],
      [DEVICE, 'up', 0.8, 0.5],
      [DEVICE, 'down', 0.7, 0.6],
      [DEVICE, 'up', 0.7, 0.6],
      [DEVICE, 'down', 0.18, 0.8],
      [DEVICE, 'move', 0.18, expect.closeTo(0.7)],
    ]);
  });

  it('does not disturb the newest hold when an older suspended hold is released', async () => {
    setBindings([
      { key: 'j', label: '', x: 0.7, y: 0.6 },
      { key: 'k', label: '', x: 0.8, y: 0.5 },
    ]);
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'j');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(1));
    key('keydown', 'k');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(3));
    key('keyup', 'j');
    await act(async () => {
      await Promise.resolve();
    });
    expect(touch).toHaveBeenCalledTimes(3);
    key('keyup', 'k');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(4));
    expect(touch.mock.calls.at(-1)).toEqual([DEVICE, 'up', 0.8, 0.5]);
  });

  it('keeps the newest pressed button on the slot and restores the previous one on release', async () => {
    setBindings([
      { key: 'j', label: '', x: 0.7, y: 0.6 },
      { key: 'k', label: '', x: 0.8, y: 0.5 },
      { key: 'l', label: '', x: 0.9, y: 0.4 },
    ]);
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'j');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(1));
    key('keydown', 'k');
    key('keydown', 'l');
    await waitFor(() => expect(touch.mock.calls.at(-1)).toEqual([DEVICE, 'down', 0.9, 0.4]));
    key('keyup', 'l');
    await waitFor(() =>
      expect(touch.mock.calls.slice(-2)).toEqual([
        [DEVICE, 'up', 0.9, 0.4],
        [DEVICE, 'down', 0.8, 0.5],
      ]),
    );
    key('keyup', 'k');
    await waitFor(() =>
      expect(touch.mock.calls.slice(-2)).toEqual([
        [DEVICE, 'up', 0.8, 0.5],
        [DEVICE, 'down', 0.7, 0.6],
      ]),
    );
    key('keyup', 'j');
    await waitFor(() => expect(touch.mock.calls.at(-1)).toEqual([DEVICE, 'up', 0.7, 0.6]));
  });

  it.each(['blur', 'unmount', 'device'])(
    '%s releases the held button instead of restoring a stale contact',
    async (reason) => {
      setBindings([
        { key: 'j', label: '', x: 0.7, y: 0.6 },
        { key: 'k', label: '', x: 0.8, y: 0.5 },
      ]);
      const hook = renderHook(() => useKeyboardJoystick());
      key('keydown', 'w');
      await waitFor(() => expect(touch).toHaveBeenCalledTimes(2));
      key('keydown', 'j');
      await waitFor(() => expect(touch).toHaveBeenCalledTimes(4));
      key('keydown', 'k');
      act(() => {
        if (reason === 'blur') window.dispatchEvent(new Event('blur'));
        if (reason === 'unmount') hook.unmount();
        if (reason === 'device') useDeviceStore.setState({ activeId: 'dev-2' });
      });
      await waitFor(() => expect(touch.mock.calls.at(-1)?.[1]).toBe('up'));
      // 松手后不能把旧触点又按回去
      expect(touch.mock.calls.filter((call) => call[1] === 'down').length).toBeLessThanOrEqual(2);
      expect(tap).not.toHaveBeenCalled();
    },
  );

  it('waits for a pending joystick down and up before pressing the button', async () => {
    const downPending = deferred();
    const upPending = deferred();
    touch.mockImplementationOnce(() => downPending.promise).mockImplementationOnce(() => upPending.promise);
    setBindings([{ key: 'j', label: '', x: 0.7, y: 0.6 }]);
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'w');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(1));
    key('keydown', 'j');
    expect(tap).not.toHaveBeenCalled();
    await act(async () => {
      downPending.resolve();
      await downPending.promise;
    });
    await waitFor(() => expect(touch.mock.calls.map((call) => call[1])).toEqual(['down', 'up']));
    await act(async () => {
      upPending.resolve();
      await upPending.promise;
    });
    await waitFor(() => expect(touch.mock.calls.map((call) => call[1])).toEqual(['down', 'up', 'down']));
    expect(touch.mock.calls.at(-1)).toEqual([DEVICE, 'down', 0.7, 0.6]);
  });

  it('does not resurrect a released takeover while an earlier down is pending', async () => {
    const pending = deferred();
    touch.mockImplementationOnce(() => pending.promise);
    setBindings([
      { key: 'j', label: '', x: 0.7, y: 0.6 },
      { key: 'k', label: '', x: 0.8, y: 0.5 },
    ]);
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'w');
    await waitFor(() => expect(touch).toHaveBeenCalledTimes(1));
    key('keydown', 'j');
    key('keydown', 'k');
    key('keyup', 'k');
    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    await waitFor(() =>
      expect(touch.mock.calls).toEqual([
        [DEVICE, 'down', 0.18, 0.8],
        [DEVICE, 'up', 0.18, 0.8],
        [DEVICE, 'down', 0.7, 0.6],
      ]),
    );
  });

  it('reserves movement keys and never activates Meta/Escape or shortcut chords', async () => {
    setBindings(
      ['Meta', 'Escape', 'w', 'ArrowUp', 'j'].map((value) => ({
        key: value,
        label: '',
        x: 0.7,
        y: 0.6 as const,
      })),
    );
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'Meta');
    key('keydown', 'Escape');
    key('keydown', 'j', { metaKey: true });
    key('keydown', 'j', { ctrlKey: true });
    key('keydown', 'j', { altKey: true });
    key('keydown', 'j', { isComposing: true });
    key('keydown', 'w');
    key('keydown', 'ArrowUp');
    await waitFor(() => expect(touch).toHaveBeenCalledWith(DEVICE, 'down', 0.18, 0.8));
    expect(tap).not.toHaveBeenCalled();
  });

  it('ignores editable descendants but releases a held key after focus moves into an input', async () => {
    setBindings([{ key: 'j', label: '', x: 0.7, y: 0.6 }]);
    renderHook(() => useKeyboardJoystick());
    const editor = document.createElement('div');
    editor.contentEditable = 'true';
    editor.setAttribute('contenteditable', 'true');
    const child = document.createElement('span');
    editor.append(child);
    document.body.append(editor);
    try {
      act(() => {
        child.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
      });
      expect(touch).not.toHaveBeenCalled();
      key('keydown', 'J', { code: 'KeyJ', shiftKey: true });
      await waitFor(() => expect(touch).toHaveBeenCalledTimes(1));
      act(() => {
        child.dispatchEvent(new KeyboardEvent('keyup', { key: 'j', code: 'KeyJ', bubbles: true }));
      });
      await waitFor(() => expect(touch).toHaveBeenCalledWith(DEVICE, 'up', 0.7, 0.6));
    } finally {
      editor.remove();
    }
  });
});

describe('Android mapped keyboard actions', () => {
  const inputs: Array<ReturnType<typeof mockActions>> = [];

  beforeEach(() => {
    useTargetScreenEditStore.getState().setEditing(null);
    inputs.length = 0;
    // Removing the active profile restarts the unchanged no-profile realtime path.
    createInput.mockReset().mockImplementation(() => ({
      owner: 'legacy-no-profile',
      send: vi.fn().mockResolvedValue(true),
      release: vi.fn().mockResolvedValue(true),
      dispose: vi.fn().mockResolvedValue(true),
    }));
    createActions.mockReset().mockImplementation(() => {
      const input = mockActions();
      inputs.push(input);
      return input;
    });
    touch.mockClear();
    tap.mockClear();
    useSessionStore.setState({ error: null });
    useDeviceStore.setState({
      activeId: DEVICE,
      devices: [{
        id: DEVICE, name: 'Pixel', uri: 'adb:1', kind: 'android', status: 'connected',
        resolution: [1080, 1920], fps: 60,
        capabilities: { multiTouch: true, maxTouchPoints: 10 },
      }],
    });
    useKeyboardMapStore.setState({
      enabled: true, editing: false, center: { x: 0.18, y: 0.8 }, radius: 0.1,
      vector: { dx: 0, dy: 0 }, pressedKeys: [],
    });
    setBindings([
      { key: 'j', label: '', x: 0.7, y: 0.6 },
      { key: 'k', label: '', x: 0.8, y: 0.5 },
      { key: 'l', label: '', x: 0.9, y: 0.4 },
    ]);
  });

  it('target editor disposes mapped movement and camera together, then restores them on exit', () => {
    useGameProfileStore.setState((state) => ({
      profiles: state.profiles.map((profile) => ({ ...profile, camera: { centerX: 0.75, centerY: 0.5 } })),
    }));
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'w');
    key('keydown', 'ArrowRight');
    expect(inputs[0]?.down).toHaveBeenCalledTimes(2);
    let cleanup!: () => void;
    act(() => { cleanup = useTargetScreenEditStore.getState().setEditing(DEVICE); });
    expect(inputs[0]?.dispose).toHaveBeenCalledTimes(1);
    key('keydown', 'ArrowLeft');
    key('keydown', 'd');
    expect(inputs[0]?.down).toHaveBeenCalledTimes(2);
    act(() => cleanup());
    key('keydown', 'ArrowLeft');
    key('keydown', 'd');
    expect(inputs[1]?.down).toHaveBeenCalledTimes(2);
  });

  it('keeps movement held during independent action press and release', () => {
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'w');
    key('keydown', 'l');
    expect(inputs[0]?.down).toHaveBeenNthCalledWith(1, 'w');
    expect(inputs[0]?.down).toHaveBeenNthCalledWith(2, 'l');
    expect(inputs[0]?.down).toHaveBeenCalledTimes(2);
    expect(inputs[0]?.up).not.toHaveBeenCalled();
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual(['l']);
    key('keyup', 'l');
    expect(inputs[0]?.up).toHaveBeenCalledExactlyOnceWith('l');
    expect(useKeyboardMapStore.getState().vector).toEqual({ dx: 0, dy: -1 });
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual([]);
    expect(createActions).toHaveBeenCalledWith(DEVICE, useGameProfileStore.getState().profiles[0]);
    expect(createInput).not.toHaveBeenCalled();
    expect(tap).not.toHaveBeenCalled();
    expect(touch).not.toHaveBeenCalled();
  });

  it.each([['j', 'k'], ['k', 'j']])(
    'releases actions independently in %s → %s order while movement stays held', (first, second) => {
      renderHook(() => useKeyboardJoystick());
      key('keydown', 'w');
      key('keydown', 'j');
      key('keydown', 'k');
      expect(vi.mocked(inputs[0]!.down).mock.calls).toEqual([['w'], ['j'], ['k']]);
      key('keyup', first);
      expect(inputs[0]?.up).toHaveBeenCalledExactlyOnceWith(first);
      key('keydown', 'd');
      expect(inputs[0]?.down).toHaveBeenLastCalledWith('d');
      expect(useKeyboardMapStore.getState().vector.dx).toBeCloseTo(Math.SQRT1_2);
      expect(useKeyboardMapStore.getState().vector.dy).toBeCloseTo(-Math.SQRT1_2);
      key('keyup', second);
      key('keyup', 'w');
      key('keyup', 'd');
      expect(vi.mocked(inputs[0]!.up).mock.calls).toEqual([[first], [second], ['w'], ['d']]);
      expect(inputs[0]?.down).toHaveBeenCalledTimes(4);
      expect(inputs[0]?.release).not.toHaveBeenCalled();
    },
  );

  it('releasing movement does not release a held action or disturb a second press', () => {
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'w');
    key('keydown', 'j');
    key('keyup', 'w');
    key('keydown', 'l');
    expect(vi.mocked(inputs[0]!.down).mock.calls).toEqual([['w'], ['j'], ['l']]);
    expect(inputs[0]?.up).toHaveBeenCalledExactlyOnceWith('w');
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual(['j', 'l']);
    key('keyup', 'j');
    expect(vi.mocked(inputs[0]!.up).mock.calls).toEqual([['w'], ['j']]);
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual(['l']);
  });

  // Transport queue cancellation and owner rotation are validated in mapped-actions adapter tests.
  it.each(['unmount', 'editing', 'disabled', 'device', 'profile', 'blur', 'hidden', 'escape'])(
    '%s cancels held logical actions with no stale keyup', async (reason) => {
      const pending = deferred();
      const hook = renderHook(() => useKeyboardJoystick());
      const original = inputs[0]!;
      vi.mocked(original.down).mockImplementationOnce(async () => { await pending.promise; });
      key('keydown', 'w');
      key('keydown', 'j');
      key('keydown', 'k');
      act(() => {
        if (reason === 'unmount') hook.unmount();
        if (reason === 'editing') useKeyboardMapStore.setState({ editing: true });
        if (reason === 'disabled') useKeyboardMapStore.setState({ enabled: false });
        if (reason === 'device') useDeviceStore.setState({ activeId: 'dev-2' });
        if (reason === 'profile') useGameProfileStore.setState({ activeId: null });
        if (reason === 'blur') window.dispatchEvent(new Event('blur'));
        if (reason === 'escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        if (reason === 'hidden') {
          vi.spyOn(document, 'hidden', 'get').mockReturnValueOnce(true);
          document.dispatchEvent(new Event('visibilitychange'));
        }
      });
      const releaseOnly = ['blur', 'hidden', 'escape'].includes(reason);
      expect(releaseOnly ? original.release : original.dispose).toHaveBeenCalledExactlyOnceWith();
      expect(releaseOnly ? original.dispose : original.release).not.toHaveBeenCalled();
      expect(useKeyboardMapStore.getState().pressedKeys).toEqual([]);
      expect(useKeyboardMapStore.getState().vector).toEqual({ dx: 0, dy: 0 });
      key('keyup', 'w'); key('keyup', 'j'); key('keyup', 'k');
      await act(async () => { pending.resolve(); await pending.promise; });
      expect(original.down).toHaveBeenCalledTimes(3);
      expect(original.up).not.toHaveBeenCalled();
      expect(createActions).toHaveBeenNthCalledWith(1, DEVICE, expect.objectContaining({ id: 'test-profile' }));
    },
  );

  it('reuses the released adapter after blur and disposes it before switching devices', () => {
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'j');
    act(() => { window.dispatchEvent(new Event('blur')); });
    key('keydown', 'k');
    expect(inputs[0]?.release).toHaveBeenCalledTimes(1);
    expect(inputs[0]?.dispose).not.toHaveBeenCalled();
    expect(inputs[0]?.down).toHaveBeenLastCalledWith('k');
    expect(createActions).toHaveBeenCalledTimes(1);
    act(() => useDeviceStore.setState((state) => ({
      activeId: 'dev-2', devices: [...state.devices, { ...state.devices[0]!, id: 'dev-2' }],
    })));
    key('keydown', 'j');
    expect(inputs[0]?.dispose).toHaveBeenCalledTimes(1);
    expect(createActions).toHaveBeenLastCalledWith('dev-2', expect.objectContaining({ id: 'test-profile' }));
    expect(inputs[1]?.down).toHaveBeenCalledExactlyOnceWith('j');
    expect(vi.mocked(inputs[0]!.dispose).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(inputs[1]!.down).mock.invocationCallOrder[0]!,
    );
  });

  it.each(['android', 'emulator'] as const)(
    'uses mapped actions when %s capabilities are unknown, without adb fallback', (kind) => {
      useDeviceStore.setState((state) => ({ devices: [{ ...state.devices[0]!, kind, capabilities: undefined }] }));
      renderHook(() => useKeyboardJoystick());
      key('keydown', 'w'); key('keydown', 'j');
      expect(vi.mocked(inputs[0]!.down).mock.calls).toEqual([['w'], ['j']]);
      expect(createInput).not.toHaveBeenCalled();
      expect(touch).not.toHaveBeenCalled();
      expect(tap).not.toHaveBeenCalled();
    },
  );

  it('heartbeats the mapped adapter and stops the timer on unmount', () => {
    vi.useFakeTimers();
    try {
      const hook = renderHook(() => useKeyboardJoystick());
      key('keydown', 'j');
      act(() => { vi.advanceTimersByTime(400); });
      expect(inputs[0]?.heartbeat).toHaveBeenCalledTimes(2);
      hook.unmount();
      act(() => { vi.advanceTimersByTime(400); });
      expect(inputs[0]?.heartbeat).toHaveBeenCalledTimes(2);
      expect(inputs[0]?.dispose).toHaveBeenCalledExactlyOnceWith();
    } finally {
      vi.useRealTimers();
    }
  });

  it('forwards logical release and repress order without waiting for transport completion', async () => {
    renderHook(() => useKeyboardJoystick());
    const pending = deferred();
    const actions = inputs[0]!;
    vi.mocked(actions.up).mockImplementationOnce(async () => { await pending.promise; });
    key('keydown', 'j'); key('keyup', 'j'); key('keydown', 'k'); key('keydown', 'j');
    expect(vi.mocked(actions.down).mock.calls).toEqual([['j'], ['k'], ['j']]);
    expect(actions.up).toHaveBeenCalledExactlyOnceWith('j');
    expect(vi.mocked(actions.down).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(actions.up).mock.invocationCallOrder[0]!);
    expect(vi.mocked(actions.up).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(actions.down).mock.invocationCallOrder[1]!);
    await act(async () => { pending.resolve(); await pending.promise; });
    expect(actions.down).toHaveBeenCalledTimes(3);
    expect(actions.up).toHaveBeenCalledTimes(1);
  });

  it('unmounting a dormant hook does not clear another hook joystick vector', () => {
    renderHook(() => useKeyboardJoystick());
    const dormant = renderHook(() => useKeyboardJoystick());
    key('keydown', 'w'); key('keydown', 'j');
    dormant.unmount();
    expect(useKeyboardMapStore.getState().vector).toEqual({ dx: 0, dy: -1 });
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual(['j']);
    expect(inputs[0]?.dispose).not.toHaveBeenCalled();
    expect(inputs[1]?.dispose).toHaveBeenCalledTimes(1);
  });

  it('forwards every mapped action without imposing frontend pointer-slot limits', () => {
    const keys = ['j', 'k', 'l', 'u', 'i', 'o', 'p', 'h', 'g', 'f'];
    setBindings(keys.map((key) => ({ key, label: '', x: 0.7, y: 0.6 })));
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'w');
    keys.forEach((value) => key('keydown', value));
    expect(vi.mocked(inputs[0]!.down).mock.calls).toEqual(['w', ...keys].map((value) => [value]));
    expect(useSessionStore.getState().error).toBeNull();
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual(keys);
    expect(inputs[0]?.up).not.toHaveBeenCalled();
  });

  it('only one mounted hook handles each physical event and does not release another adapter', () => {
    const first = renderHook(() => useKeyboardJoystick());
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'w'); key('keydown', 'j');
    expect(inputs[0]?.down).toHaveBeenCalledTimes(2);
    expect(inputs[1]?.down).not.toHaveBeenCalled();
    first.unmount();
    expect(inputs[0]?.dispose).toHaveBeenCalledTimes(1);
    expect(inputs[1]?.dispose).not.toHaveBeenCalled();
    key('keyup', 'w'); key('keyup', 'j');
    expect(inputs[1]?.up).not.toHaveBeenCalled();
    key('keydown', 'k');
    expect(inputs[1]?.down).toHaveBeenCalledExactlyOnceWith('k');
  });

  it('routes camera arrows and WASD through the same logical adapter without action highlighting', () => {
    useGameProfileStore.setState((state) => ({
      profiles: state.profiles.map((profile) => ({ ...profile, camera: { centerX: 0.75, centerY: 0.5 } })),
    }));
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'ArrowUp');
    expect(inputs[0]?.down).toHaveBeenCalledExactlyOnceWith('arrowup');
    expect(useKeyboardMapStore.getState().vector).toEqual({ dx: 0, dy: 0 });
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual([]);
    key('keyup', 'ArrowUp'); key('keydown', 'w');
    expect(inputs[0]?.up).toHaveBeenCalledExactlyOnceWith('arrowup');
    expect(inputs[0]?.down).toHaveBeenLastCalledWith('w');
    expect(useKeyboardMapStore.getState().vector).toEqual({ dx: 0, dy: -1 });
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual([]);
  });
});
describe.each(['windows', 'android'] as const)('%s pressed action keys', (kind) => {
  beforeEach(() => {
    useTargetScreenEditStore.getState().setEditing(null);
    touch.mockReset().mockResolvedValue(undefined);
    tap.mockReset().mockResolvedValue(undefined);
    createActions.mockReset().mockImplementation(mockActions);
    createInput.mockReset().mockImplementation(() => ({
      owner: 'pressed-key-test',
      send: vi.fn().mockResolvedValue(true),
      release: vi.fn().mockResolvedValue(true),
      dispose: vi.fn().mockResolvedValue(true),
    }));
    useDeviceStore.setState({
      activeId: DEVICE,
      devices: [
        { id: DEVICE, name: 'Test', uri: 'test:', kind, status: 'connected', resolution: null, fps: 60 },
      ],
    });
    useKeyboardMapStore.setState({
      enabled: true,
      editing: false,
      pressedKeys: [],
      vector: { dx: 0, dy: 0 },
    });
    setBindings([
      { key: 'J', label: '', x: 0.7, y: 0.6 },
      { key: 'Space', label: '', x: 0.8, y: 0.5 },
      { key: 'Shift', label: '', x: 0.9, y: 0.4 },
    ]);
  });

  it('tracks accepted normalized keys once and retains tap highlighting until physical keyup', async () => {
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'J', { code: 'KeyJ', shiftKey: true });
    key('keydown', ' ');
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual(['j', ' ']);
    const snapshot = useKeyboardMapStore.getState().pressedKeys;
    key('keydown', 'J', { code: 'KeyJ', repeat: true });
    key('keydown', 'J', { code: 'KeyJ' });
    key('keydown', ' ');
    expect(useKeyboardMapStore.getState().pressedKeys).toBe(snapshot);
    await act(async () => {
      await Promise.resolve();
    });
    // Tap RPC/down+up completion is not the physical keyboard release.
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual(['j', ' ']);
    key('keyup', 'j', { code: 'KeyJ' });
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual([' ']);
    key('keyup', ' ');
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual([]);
  });

  it('excludes movement, unmapped, repeated-only and editable-target keydowns', () => {
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'w');
    key('keydown', 'q');
    key('keydown', 'j', { repeat: true });
    key('keydown', 'j', { ctrlKey: true });
    const input = document.createElement('input');
    document.body.append(input);
    try {
      act(() => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
      });
      expect(useKeyboardMapStore.getState().pressedKeys).toEqual([]);
      key('keyup', 'w');
      key('keydown', 'j', { code: 'KeyJ' });
      expect(useKeyboardMapStore.getState().pressedKeys).toEqual(['j']);
      act(() => {
        input.dispatchEvent(new KeyboardEvent('keyup', { key: 'j', code: 'KeyJ', bubbles: true }));
      });
      expect(useKeyboardMapStore.getState().pressedKeys).toEqual([]);
    } finally {
      input.remove();
    }
  });

  it('removes the original normalized key even when keyup has a changed key value', () => {
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'J', { code: 'KeyJ' });
    key('keyup', 'Unidentified', { code: 'KeyJ' });
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual([]);
  });

  it('keeps shared normalized keys pressed until both physical keys release', () => {
    renderHook(() => useKeyboardJoystick());
    key('keydown', 'Shift', { code: 'ShiftLeft' });
    key('keydown', 'Shift', { code: 'ShiftRight' });
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual(['shift']);
    key('keyup', 'Shift', { code: 'ShiftLeft' });
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual(['shift']);
    key('keyup', 'Shift', { code: 'ShiftRight' });
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual([]);
  });

  it.each(['disabled', 'editing', 'blur', 'unmount'])('clears physical action state on %s', (reason) => {
    const hook = renderHook(() => useKeyboardJoystick());
    key('keydown', 'j');
    key('keydown', ' ');
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual(['j', ' ']);
    act(() => {
      if (reason === 'disabled') useKeyboardMapStore.getState().setEnabled(false);
      if (reason === 'editing') useKeyboardMapStore.getState().setEditing(true);
      if (reason === 'blur') window.dispatchEvent(new Event('blur'));
      if (reason === 'unmount') hook.unmount();
    });
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual([]);
    key('keyup', 'j');
    key('keyup', ' ');
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual([]);
  });
});

describe('keyboard mapping key contract', () => {
  it.each([
    ['J', 'j'],
    ['Space', ' '],
    ['Spacebar', ' '],
    [' ', ' '],
    ['Ctrl', 'control'],
    ['Control', 'control'],
    ['SHIFT', 'shift'],
    ['Alt', 'alt'],
    ['Tab', 'tab'],
    ['F1', 'f1'],
    ['F12', 'f12'],
    [';', ';'],
    ['1', '1'],
  ])('normalizes %j to %j', (input, expected) => {
    expect(normalizeMappingKey(input)).toBe(expected);
  });

  it.each([
    'Meta',
    'Escape',
    'Esc',
    'OS',
    'w',
    'A',
    's',
    'D',
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    '',
    'Enter',
    'F13',
    'Ctrl+J',
    '\n',
  ])('rejects reserved or unsupported %j', (input) => {
    expect(normalizeMappingKey(input)).toBeNull();
  });

  it('labels keys consistently and recognizes only joystick movement keys', () => {
    expect([' ', 'Shift', 'Control', 'Alt', 'Tab', 'f12', 'j'].map(mappingKeyLabel)).toEqual([
      'Space',
      'Shift',
      'Ctrl',
      'Alt',
      'Tab',
      'F12',
      'J',
    ]);
    expect(mappingKeyLabel('Escape')).toBe('Escape');
    expect(['w', 'A', 'ArrowUP'].every(isMovementKey)).toBe(true);
    expect(['j', ' ', 'Meta', 'up', 'constructor'].some(isMovementKey)).toBe(false);
  });
});
