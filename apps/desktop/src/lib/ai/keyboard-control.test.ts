import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runKeyboardControl } from './keyboard-control';
import { rpc } from '@/lib/rpc/transport';
import type { RealtimeInputEvent } from '@/lib/input/realtime-input';
import { useDeviceStore } from '@/stores/device.store';
import { useGameProfileStore, type GameProfile } from '@/stores/gameProfile.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';
import { useUiStore } from '@/stores/ui.store';

vi.mock('@/lib/rpc/transport', () => ({ rpc: vi.fn(() => Promise.resolve({ ok: true })) }));
const transport = vi.mocked(rpc);
const profile: GameProfile = {
  id: 'game',
  name: 'Game',
  packageName: '',
  note: '',
  joystick: { centerX: 0.2, centerY: 0.7, radius: 0.1 },
  buttons: [
    { key: 'j', label: 'Fire', x: 0.8, y: 0.6 },
    { key: 'k', label: 'Jump', x: 0.9, y: 0.5 },
  ],
};
const down = (key: string, atMs = 0) => ({ atMs, phase: 'down', key });
const up = (key: string, atMs = 0) => ({ atMs, phase: 'up', key });
function calls(): { deviceId: string; owner: string; event: RealtimeInputEvent }[] {
  return transport.mock.calls.map(
    (call) => call[1] as unknown as { deviceId: string; owner: string; event: RealtimeInputEvent },
  );
}
function events(): RealtimeInputEvent[] {
  return calls().map((call) => call.event);
}
function mappedCalls() {
  return transport.mock.calls.filter(([method]) => method.startsWith('mapping.'))
    .map(([method, params]) => ({ method, ...(params as { owner: string; deviceId: string; key?: string; phase?: string; profile?: GameProfile }) }));
}
function mappedEvents() {
  return mappedCalls().filter((call) => call.method === 'mapping.action')
    .map(({ key, phase }) => ({ key, phase }));
}
function expectMappedRelease() {
  expect(mappedCalls().at(-1)).toMatchObject({ method: 'mapping.release' });
  expect(transport.mock.calls.every(([method]) => method !== 'device.input')).toBe(true);
}
async function flush(): Promise<void> {
  for (let index = 0; index < 30; index += 1) await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  useKeyboardMapStore.setState({ aiFeedback: null });
  transport.mockReset().mockResolvedValue({ ok: true });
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
  useGameProfileStore.setState({ activeId: profile.id, profiles: [profile] });
  useKeyboardMapStore.setState({ enabled: false, editing: false, center: { x: 0.5, y: 0.5 }, radius: 0.3 });
  useUiStore.setState({ controlMode: false, recordMode: 'off', recordActionMode: false });
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('disabled profile joystick', () => {
  beforeEach(() => {
    useGameProfileStore.setState({ profiles: [{ ...profile, joystick: { ...profile.joystick, enabled: false } }] });
  });
  it('rejects an entire mapped movement plan before dispatch, including an action prefix', async () => {
    await expect(runKeyboardControl({ mode: 'mapped', events: [down('j'), down('w')] })).rejects.toThrow('joystick is disabled');
    expect(transport).not.toHaveBeenCalled();
  });
  it('still accepts action-only mapped plans and explicit native keys', async () => {
    await runKeyboardControl({ mode: 'mapped', events: [down('j'), up('j')] });
    expect(mappedEvents()).toContainEqual({ key: 'j', phase: 'down' });
    expectMappedRelease();
    transport.mockClear();
    await runKeyboardControl({ mode: 'native', events: [down('w'), up('w')] });
    expect(events()).toContainEqual(expect.objectContaining({ type: 'key', phase: 'down' }));
  });
});

describe('iOS mapped replay', () => {
  beforeEach(() => {
    useDeviceStore.setState((state) => ({
      devices: state.devices.map((device) => ({ ...device, kind: 'ios' })),
    }));
  });

  it('replays sequential joystick and action contacts and releases the owner', async () => {
    await runKeyboardControl({ mode: 'mapped', events: [down('w'), up('w'), down('j'), up('j')] });
    expect(mappedEvents()).toEqual([
      { key: 'w', phase: 'down' }, { key: 'w', phase: 'up' },
      { key: 'j', phase: 'down' }, { key: 'j', phase: 'up' },
    ]);
    expectMappedRelease();
  });

  it('rejects simultaneous touches before any input', async () => {
    await expect(runKeyboardControl({ mode: 'mapped', events: [down('w'), down('j')] })).rejects.toThrow('单指');
    expect(transport).not.toHaveBeenCalled();
  });

  it('rejects native Android keys before any input', async () => {
    await expect(runKeyboardControl({ mode: 'native', events: [down('j')] })).rejects.toThrow('原生键盘');
    expect(transport).not.toHaveBeenCalled();
  });

  it('releases a held iOS contact when replay is cancelled', async () => {
    const controller = new AbortController();
    const plan = runKeyboardControl({ mode: 'mapped', events: [down('w'), up('w', 1000)] }, controller.signal);
    const rejected = expect(plan).rejects.toThrow('cancelled');
    await flush();
    controller.abort();
    await rejected;
    expectMappedRelease();
  });
});

describe('AI mapped visual feedback', () => {
  it('shows independent movement and action state even with manual mapping disabled, then clears', async () => {
    const result = runKeyboardControl({
      mode: 'mapped',
      events: [down('w'), down('j'), up('j', 200), up('w', 400)],
    });
    await flush();
    expect(useKeyboardMapStore.getState().aiFeedback).toMatchObject({
      deviceId: 'android:a',
      profileId: 'game',
      keys: ['j'],
      vector: { dx: 0, dy: -1 },
    });
    await vi.advanceTimersByTimeAsync(200);
    expect(useKeyboardMapStore.getState().aiFeedback).toMatchObject({ keys: [], vector: { dx: 0, dy: -1 } });
    await vi.advanceTimersByTimeAsync(200);
    await result;
    expect(useKeyboardMapStore.getState().aiFeedback).toBeNull();
  });
  it('a completed tap stays visible briefly without delaying input completion', async () => {
    await runKeyboardControl({ mode: 'mapped', events: [down('k')] });
    expect(useKeyboardMapStore.getState().aiFeedback?.keys).toEqual(['k']);
    await vi.advanceTimersByTimeAsync(120);
    expect(useKeyboardMapStore.getState().aiFeedback).toBeNull();
  });
  it('cancellation clears AI feedback without clearing physical keyboard state', async () => {
    useKeyboardMapStore.setState({ pressedKeys: ['k'] });
    const controller = new AbortController();
    const result = runKeyboardControl(
      { mode: 'mapped', events: [down('j'), up('j', 1000)] },
      controller.signal,
    );
    const rejected = expect(result).rejects.toThrow(/cancelled/);
    await flush();
    controller.abort();
    expect(useKeyboardMapStore.getState().aiFeedback).toBeNull();
    await rejected;
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual(['k']);
  });
});

describe('input send failure reporting', () => {
  it('keeps the engine reason visible instead of a bare send failure', async () => {
    transport.mockRejectedValueOnce(new Error('scrcpy 控制通道已关闭')).mockResolvedValue({ ok: true });
    await expect(runKeyboardControl({ mode: 'mapped', events: [down('w')] })).rejects.toThrow(
      /input send failed：.*scrcpy 控制通道已关闭/,
    );
  });
});

describe('explicit background model execution', () => {
  it('keeps movement on blur/hidden but still releases on explicit abort', async () => {
    const controller = new AbortController();
    const result = runKeyboardControl(
      { mode: 'mapped', events: [down('w'), up('w', 9000)] },
      controller.signal,
      { allowBackground: true },
    );
    const rejected = expect(result).rejects.toThrow(/cancelled/);
    await flush();
    window.dispatchEvent(new Event('blur'));
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(mappedCalls().some((call) => call.method === 'mapping.release')).toBe(false);
    controller.abort();
    await rejected;
    expectMappedRelease();
  });

  it('still rejects mapping editing even when background execution is allowed', async () => {
    useKeyboardMapStore.setState({ editing: true });
    await expect(
      runKeyboardControl({ mode: 'mapped', events: [down('w')] }, undefined, { allowBackground: true }),
    ).rejects.toThrow(/editing/);
    expect(transport).not.toHaveBeenCalled();
  });
});

describe('native keyboard plans (mock transport, no physical device)', () => {
  it('executes Ctrl+J in stable parallel timestamp order with modifier state and owner release', async () => {
    const result = runKeyboardControl({
      mode: 'native',
      events: [down('Ctrl'), down('j'), up('j', 100), up('Ctrl', 100)],
    });
    await flush();
    expect(events()).toEqual([
      { type: 'key', phase: 'down', keycode: 113, metastate: 0x1000, repeat: 0 },
      { type: 'key', phase: 'down', keycode: 38, metastate: 0x1000, repeat: 0 },
    ]);
    await vi.advanceTimersByTimeAsync(99);
    expect(events()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(JSON.parse(await result)).toEqual({ mode: 'native', device: 'android:a', eventsExecuted: 4 });
    expect(events().slice(2)).toEqual([
      { type: 'key', phase: 'up', keycode: 38, metastate: 0x1000 },
      { type: 'key', phase: 'up', keycode: 113, metastate: 0 },
      { type: 'release' },
    ]);
    expect(new Set(calls().map((call) => call.owner)).size).toBe(1);
    expect(calls().every((call) => call.deviceId === 'android:a')).toBe(true);
  });

  it.each([
    ['a', 29],
    ['KeyZ', 54],
    ['0', 7],
    ['Digit9', 16],
    ['Space', 62],
    ['Enter', 66],
    ['Backspace', 67],
    ['backspace', 67],
    ['Delete', 67],
    ['delete', 67],
    ['Tab', 61],
    ['Escape', 111],
    ['Home', 122],
    ['ArrowLeft', 21],
    ['F1', 131],
    ['F12', 142],
    ['Shift', 59],
    ['Alt', 57],
  ])('parses %s to Android physical keycode %i', async (key, keycode) => {
    await runKeyboardControl({ mode: 'native', events: [down(key)] });
    expect(events()[0]).toMatchObject({ type: 'key', phase: 'down', keycode });
    expect(events().at(-1)).toEqual({ type: 'release' });
  });

  it('tracks raw keycodes and left/right modifiers independently', async () => {
    await runKeyboardControl({
      mode: 'native',
      events: [
        { atMs: 0, phase: 'down', keycode: 60 },
        down('Shift'),
        down('Alt'),
        up('Shift'),
        down('Enter'),
        { atMs: 0, phase: 'up', keycode: 60 },
        up('Alt'),
      ],
    });
    expect(
      events()
        .filter((event) => event.type === 'key')
        .map((event) => event.metastate),
    ).toEqual([1, 1, 3, 3, 3, 2, 0]);
  });

  it('accepts emulator and releases all final held keys without requiring explicit up', async () => {
    useDeviceStore.setState((state) => ({
      devices: state.devices.map((device) => ({ ...device, kind: 'emulator' })),
    }));
    await runKeyboardControl({
      mode: 'native',
      events: [{ atMs: 0, phase: 'down', keycode: 2_147_483_647 }],
    });
    expect(events()).toHaveLength(2);
    expect(events().at(-1)).toEqual({ type: 'release' });
  });

  it('does not synthesize DOM keys, and creates distinct owners for separate calls', async () => {
    const listener = vi.fn();
    window.addEventListener('keydown', listener);
    try {
      await runKeyboardControl({ mode: 'native', events: [down('a')] });
      await runKeyboardControl({ mode: 'native', events: [down('a')] });
      expect(listener).not.toHaveBeenCalled();
      expect(new Set(calls().map((call) => call.owner)).size).toBe(2);
    } finally {
      window.removeEventListener('keydown', listener);
    }
  });
});

describe('mapped keyboard plans', () => {
  it('combines normalized directions with independent button contacts at the requested times', async () => {
    const result = runKeyboardControl({
      mode: 'mapped',
      events: [
        down('w'),
        down('d'),
        down('j'),
        down('k'),
        up('k', 50),
        up('j', 100),
        up('w', 100),
        up('d', 100),
      ],
    });
    await flush();
    expect(mappedEvents()).toEqual(['w', 'd', 'j', 'k'].map((key) => ({ key, phase: 'down' })));
    expect(mappedCalls()[0]?.profile).toEqual(profile);
    await vi.advanceTimersByTimeAsync(50);
    expect(mappedEvents().slice(4)).toEqual([{ key: 'k', phase: 'up' }]);
    await vi.advanceTimersByTimeAsync(50);
    expect(JSON.parse(await result)).toMatchObject({ eventsExecuted: 8 });
    expect(mappedEvents().slice(5)).toEqual(['j', 'w', 'd'].map((key) => ({ key, phase: 'up' })));
    expectMappedRelease();
    expect(new Set(mappedCalls().map((call) => call.owner)).size).toBe(1);
  });

  it('passes opposite logical directions unchanged to the mapping engine', async () => {
    await runKeyboardControl({
      mode: 'mapped',
      events: [down('w'), down('s'), up('s'), up('w')],
    });
    expect(mappedEvents()).toEqual([
      { key: 'w', phase: 'down' }, { key: 's', phase: 'down' },
      { key: 's', phase: 'up' }, { key: 'w', phase: 'up' },
    ]);
    expectMappedRelease();
  });

  it('allocates all 9 independent action slots plus joystick and frees slots for tap reuse', async () => {
    const keys = ['j', 'k', 'l', 'q', 'e', 'r', 't', 'y', 'u'];
    useGameProfileStore.setState({
      profiles: [{ ...profile, buttons: keys.map((key) => ({ key, label: key, x: 0.8, y: 0.5 })) }],
    });
    await runKeyboardControl({ mode: 'mapped', events: [down('w'), ...keys.map((key) => down(key))] });
    expect(mappedEvents()).toEqual(['w', ...keys].map((key) => ({ key, phase: 'down' })));
    expectMappedRelease();
  });
});

describe('customized mapped plans', () => {
  const custom: GameProfile = {
    ...profile,
    joystick: { ...profile.joystick, keys: { up: 'i', left: 'j', down: 'k', right: 'l' } },
    camera: { centerX: 0.5, centerY: 0.5, keys: { up: 't', left: 'f', down: 'g', right: 'h' } },
    buttons: [{ key: 'w', label: 'Fire', x: 0.8, y: 0.6 }, { key: 'Space', label: 'Jump', x: 0.9, y: 0.5 }],
  };
  beforeEach(() => useGameProfileStore.setState({ profiles: [custom] }));

  it('uses configured movement, camera and button keys without DOM keyboard events', async () => {
    const listener = vi.fn();
    window.addEventListener('keydown', listener);
    try {
      await runKeyboardControl({ mode: 'mapped', events: [down('I'), down('T'), down('w'), down('space'), up('Space')] });
      expect(mappedEvents()).toEqual([
        { key: 'i', phase: 'down' }, { key: 't', phase: 'down' },
        { key: 'w', phase: 'down' }, { key: ' ', phase: 'down' }, { key: ' ', phase: 'up' },
      ]);
      expect(listener).not.toHaveBeenCalled();
      expectMappedRelease();
      expect(useKeyboardMapStore.getState().aiFeedback?.keys).toEqual(['w', ' ']);
    } finally {
      window.removeEventListener('keydown', listener);
    }
  });

  it('rejects obsolete default movement keys before sending a valid prefix', async () => {
    await expect(runKeyboardControl({ mode: 'mapped', events: [down('i'), down('a')] })).rejects.toThrow('Unmapped');
    expect(transport).not.toHaveBeenCalled();
  });

  it('prevalidates camera/button multi-contact on iOS', async () => {
    useDeviceStore.setState((state) => ({ devices: state.devices.map((device) => ({ ...device, kind: 'ios' })) }));
    await expect(runKeyboardControl({ mode: 'mapped', events: [down('t'), down('w')] })).rejects.toThrow('单指');
    expect(transport).not.toHaveBeenCalled();
  });

  it('heartbeats held mappings and clears the lease timer after completion', async () => {
    const plan = runKeyboardControl({ mode: 'mapped', events: [down('i'), up('i', 1000)] });
    await flush();
    await vi.advanceTimersByTimeAsync(750);
    expect(mappedCalls().filter((call) => call.method === 'mapping.heartbeat')).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(250);
    await plan;
    expectMappedRelease();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts on heartbeat failure, releases its owner and never sends the delayed up', async () => {
    transport.mockImplementation((method) => method === 'mapping.heartbeat'
      ? Promise.reject(new Error('lease socket closed')) : Promise.resolve({ ok: true }));
    const plan = runKeyboardControl({ mode: 'mapped', events: [down('i'), up('i', 1000)] });
    const rejected = expect(plan).rejects.toThrow('mapping heartbeat failed');
    await flush();
    await vi.advanceTimersByTimeAsync(250);
    await rejected;
    expect(mappedEvents()).toEqual([{ key: 'i', phase: 'down' }]);
    expectMappedRelease();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('prevalidates the camera-reserved action slot before sending any prefix', async () => {
    const keys = ['q', 'e', 'r', 'y', 'u', 'o', 'p', 'z', 'x'];
    useGameProfileStore.setState({ profiles: [{ ...custom, buttons: keys.map((key) => ({ key, label: key, x: 0.5, y: 0.5 })) }] });
    await expect(runKeyboardControl({ mode: 'mapped', events: keys.map((key) => down(key)) })).rejects.toThrow('8 action');
    expect(transport).not.toHaveBeenCalled();
  });

  it('reports mapping cleanup failure', async () => {
    transport.mockImplementation((method) => method === 'mapping.release'
      ? Promise.reject(new Error('release failed')) : Promise.resolve({ ok: true }));
    await expect(runKeyboardControl({ mode: 'mapped', events: [down('i')] })).rejects.toThrow('cleanup failed');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('whole-plan validation before any I/O', () => {
  it.each([
    {},
    { mode: 'bad', events: [down('a')] },
    { mode: 'native', events: [] },
    { mode: 'native', events: Array.from({ length: 101 }, () => down('a')) },
    { mode: 'native', events: [down('a')], extra: true },
    { mode: 'native', events: [down('a'), { ...up('a'), extra: 1 }] },
    { mode: 'native', events: [down('a'), down('KeyA')] },
    { mode: 'native', events: [down('a'), up('b')] },
    { mode: 'native', events: [down('a', 100), up('a', 99)] },
    { mode: 'native', events: [down('a'), up('a', 10_001)] },
    { mode: 'native', events: [{ atMs: 0.1, phase: 'down', key: 'a' }] },
    { mode: 'native', events: [{ atMs: '0', phase: 'down', key: 'a' }] },
    { mode: 'native', events: [{ atMs: 0, phase: 'press', key: 'a' }] },
    { mode: 'native', events: [{ atMs: 0, phase: 'down', key: 1 }] },
    { mode: 'native', events: [{ atMs: 0, phase: 'down', key: 'a', keycode: 29 }] },
    { mode: 'native', events: [{ atMs: 0, phase: 'down', keycode: 2_147_483_648 }] },
    { mode: 'native', events: [{ atMs: 0, phase: 'down', keycode: -1 }] },
    { mode: 'native', events: [{ atMs: 0, phase: 'down', keycode: 1.5 }] },
    { mode: 'native', events: [down('Ctrl+J')] },
    { mode: 'mapped', events: [down('w'), down('unknown')] },
    { mode: 'mapped', events: [down('k'), down('k')] },
    { mode: 'mapped', events: [up('k')] },
    { mode: 'mapped', events: [{ atMs: 0, phase: 'down', keycode: 29 }] },
  ])('rejects invalid plan %# without sending even its valid prefix', async (args) => {
    await expect(runKeyboardControl(args)).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
  });

  it('rejects ten simultaneous action contacts before I/O', async () => {
    const keys = ['j', 'k', 'l', 'q', 'e', 'r', 't', 'y', 'u', 'i'];
    useGameProfileStore.setState({
      profiles: [{ ...profile, buttons: keys.map((key) => ({ key, label: key, x: 0.5, y: 0.5 })) }],
    });
    await expect(
      runKeyboardControl({ mode: 'mapped', events: keys.map((key) => down(key)) }),
    ).rejects.toThrow('9 action');
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([
    'disconnected',
    'unsupported',
    'editing',
    'recording',
    'recordAction',
    'hidden',
    'missing profile',
    'bad coordinates',
  ])('rejects initial %s gate without I/O', async (scenario) => {
    if (scenario === 'disconnected') useDeviceStore.setState({ devices: [] });
    if (scenario === 'unsupported')
      useDeviceStore.setState((state) => ({
        devices: state.devices.map((device) => ({ ...device, kind: 'windows' })),
      }));
    if (scenario === 'editing') useKeyboardMapStore.setState({ editing: true });
    if (scenario === 'recording') useUiStore.setState({ recordMode: 'marquee' });
    if (scenario === 'recordAction') useUiStore.setState({ recordActionMode: true });
    if (scenario === 'hidden') Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    if (scenario === 'missing profile') useGameProfileStore.setState({ activeId: null });
    if (scenario === 'bad coordinates')
      useGameProfileStore.setState({
        profiles: [{ ...profile, joystick: { ...profile.joystick, radius: NaN } }],
      });
    await expect(runKeyboardControl({ mode: 'mapped', events: [down('w')] })).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
  });
});

describe('cancellation and guaranteed cleanup', () => {
  it.each([
    'signal',
    'blur',
    'hidden',
    'device switch',
    'disconnect',
    'profile switch',
    'profile update',
    'editing',
    'recording',
  ])('cancels immediately on %s during a delay and removes listeners', async (scenario) => {
    const controller = new AbortController();
    const removeWindow = vi.spyOn(window, 'removeEventListener');
    const removeDocument = vi.spyOn(document, 'removeEventListener');
    const result = runKeyboardControl(
      { mode: 'native', events: [down('a'), up('a', 10_000)] },
      controller.signal,
    ).catch((error: unknown) => error);
    await flush();
    expect(events()).toHaveLength(1);
    if (scenario === 'signal') controller.abort();
    if (scenario === 'blur') window.dispatchEvent(new Event('blur'));
    if (scenario === 'hidden') {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }
    if (scenario === 'device switch') useDeviceStore.setState({ activeId: 'android:b' });
    if (scenario === 'disconnect') useDeviceStore.setState({ devices: [] });
    if (scenario === 'profile switch') useGameProfileStore.setState({ activeId: null });
    if (scenario === 'profile update')
      useGameProfileStore.setState({ profiles: [{ ...profile, name: 'Changed' }] });
    if (scenario === 'editing') useKeyboardMapStore.setState({ editing: true });
    if (scenario === 'recording') useUiStore.setState({ recordMode: 'marquee' });
    await flush();
    expect(await result).toBeInstanceOf(Error);
    expect(events()).toEqual([
      { type: 'key', phase: 'down', keycode: 29, metastate: 0, repeat: 0 },
      { type: 'release' },
    ]);
    expect(vi.getTimerCount()).toBe(0);
    expect(removeWindow).toHaveBeenCalledWith('blur', expect.any(Function));
    expect(removeDocument).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    window.dispatchEvent(new Event('blur'));
    controller.abort();
    await flush();
    expect(events()).toHaveLength(2);
  });

  it('never sends another mapped action when abort arrives before its first down settles', async () => {
    let settle!: (value: unknown) => void;
    transport.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    const controller = new AbortController();
    const result = runKeyboardControl(
      { mode: 'mapped', events: [down('w'), down('j')] },
      controller.signal,
    ).catch((error: unknown) => error);
    await flush();
    expect(mappedEvents()).toEqual([{ key: 'w', phase: 'down' }]);
    controller.abort();
    await flush();
    expect(mappedCalls()).toHaveLength(1); // owner release must wait behind the in-flight down
    settle({ ok: true });
    await flush();
    expect(await result).toBeInstanceOf(Error);
    expect(mappedEvents()).toEqual([{ key: 'w', phase: 'down' }]);
    expectMappedRelease();
  });

  it('rejects an already aborted signal without I/O', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      runKeyboardControl({ mode: 'native', events: [down('a')] }, controller.signal),
    ).rejects.toThrow('cancelled');
    expect(transport).not.toHaveBeenCalled();
  });

  it('reports send false and still disposes instead of falling back to ADB', async () => {
    transport.mockRejectedValueOnce(new Error('input socket failed'));
    await expect(runKeyboardControl({ mode: 'native', events: [down('a'), down('b')] })).rejects.toThrow(
      'send failed',
    );
    // Failed writes compensate with release; disposal still releases independently.
    expect(transport.mock.calls.map((call) => call[0])).toEqual(['device.input', 'device.input', 'device.input']);
    expect(events().at(-1)).toEqual({ type: 'release' });
  });

  it.each([false, true])('reports cleanup false even when cancelled=%s', async (cancel) => {
    transport.mockImplementation((_method, params) => {
      if ((params as { event?: RealtimeInputEvent }).event?.type === 'release')
        return Promise.reject(new Error('release socket failed'));
      return Promise.resolve({ ok: true });
    });
    const controller = new AbortController();
    const result = runKeyboardControl(
      { mode: 'native', events: [down('a'), up('a', 100)] },
      controller.signal,
    ).catch((error: unknown) => error);
    await flush();
    if (cancel) controller.abort();
    else await vi.advanceTimersByTimeAsync(100);
    const error = await result;
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toContain('cleanup failed');
    expect(events().filter((event) => event.type === 'release')).toHaveLength(2);
  });
});
