import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useScreenSurface } from './use-screen-surface';
import { useDeviceStore } from '@/stores/device.store';
import { useSessionStore } from '@/stores/session.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';
import { useUiStore } from '@/stores/ui.store';
import { useTargetScreenEditStore } from '@/stores/targetScreenEdit.store';
import { createRealtimeInput } from '@/lib/input/realtime-input';

vi.mock('@/lib/input/realtime-input', () => ({ createRealtimeInput: vi.fn() }));
const sessions: { send: ReturnType<typeof vi.fn>; release: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }[] = [];
const activate = vi.fn();
const pick = vi.fn();
const frame = { imageUrl: '', index: 0, resolution: [100, 100] as const, node: null, pending: null, tick: 0, fps: 30, captureMs: 0, detections: [], ts: 0 };
function Surface({ region = false }: { region?: boolean }) {
  const { viewportRef, handlers } = useScreenSurface({
    deviceId: 'a', active: true, activeInGrid: true, frame,
    onActivate: activate, ...(region ? { onRegionPick: pick } : {}),
  });
  return <div data-testid="surface" ref={viewportRef} {...handlers} />;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
  sessions.length = 0;
  useTargetScreenEditStore.getState().setEditing(null);
  useDeviceStore.setState({ devices: [{ id: 'a', kind: 'android', status: 'connected', name: 'a', uri: 'a', resolution: [100, 100], fps: 30 }] });
  useKeyboardMapStore.setState({ editing: false });
  useUiStore.setState({ controlMode: true, recordMode: 'off', recordActionMode: false });
  vi.mocked(createRealtimeInput).mockImplementation(() => {
    const session = { owner: `owner-${sessions.length}`, send: vi.fn().mockResolvedValue(true), release: vi.fn().mockResolvedValue(true), dispose: vi.fn().mockResolvedValue(true) };
    sessions.push(session);
    return session;
  });
});

describe('screen target editor lock', () => {
  it('releases a held native mouse contact on editor entry and cannot resume it on exit', () => {
    useDeviceStore.setState((state) => ({ devices: state.devices.map((device) => ({ ...device, kind: 'windows' })) }));
    const touch = vi.fn().mockResolvedValue(true);
    const originalTouch = useSessionStore.getState().touch;
    useSessionStore.setState({ touch });
    const view = render(<Surface />);
    try {
      const target = screen.getByTestId('surface');
      target.setPointerCapture = vi.fn();
      const pointer = (name: string, buttons: number) => {
        const event = new MouseEvent(name, { clientX: 50, clientY: 50, button: 0, buttons, bubbles: true });
        Object.defineProperty(event, 'pointerId', { value: 1 });
        fireEvent(target, event);
      };
      pointer('pointerdown', 1);
      expect(touch).toHaveBeenCalledWith('a', 'down', 0.5, 0.5);
      let cleanup!: () => void;
      act(() => { cleanup = useTargetScreenEditStore.getState().setEditing('a'); });
      expect(touch).toHaveBeenLastCalledWith('a', 'up', 0.5, 0.5);
      act(() => cleanup());
      touch.mockClear();
      pointer('pointermove', 1);
      pointer('pointerup', 0);
      expect(touch).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      useSessionStore.setState({ touch: originalTouch });
    }
  });
  it('blocks the compatibility mouse region path, without leaving it locked after editor exit', () => {
    render(<Surface region />);
    const target = screen.getByTestId('surface');
    let cleanup!: () => void;
    act(() => { cleanup = useTargetScreenEditStore.getState().setEditing('a'); });
    fireEvent.mouseDown(target, { clientX: 10, clientY: 10 });
    fireEvent.mouseMove(target, { clientX: 60, clientY: 60 });
    fireEvent.mouseUp(target);
    expect(pick).not.toHaveBeenCalled();
    act(() => cleanup());
    fireEvent.mouseDown(target, { clientX: 10, clientY: 10 });
    fireEvent.mouseMove(target, { clientX: 60, clientY: 60 });
    fireEvent.mouseUp(target);
    expect(pick).toHaveBeenCalledWith([0.1, 0.1, 0.5, 0.5]);
  });
  it('disposes mouse and touch/wheel owners only for the locked device and restores them on cleanup', () => {
    render(<Surface />);
    expect(sessions).toHaveLength(2);
    const target = screen.getByTestId('surface');
    fireEvent.wheel(target, { deltaY: 50, clientX: 50, clientY: 50 });
    expect(sessions[0]?.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'scroll' }));
    sessions.forEach((session) => session.send.mockClear());
    act(() => { useTargetScreenEditStore.getState().setEditing('other'); });
    expect(sessions.every((session) => session.dispose.mock.calls.length === 0)).toBe(true);
    let cleanup!: () => void;
    act(() => { cleanup = useTargetScreenEditStore.getState().setEditing('a'); });
    expect(sessions.every((session) => session.dispose.mock.calls.length === 1)).toBe(true);
    fireEvent.pointerDown(target, { pointerType: 'touch', pointerId: 1, button: 0 });
    fireEvent.pointerMove(target, { pointerType: 'mouse', buttons: 1 });
    fireEvent.pointerUp(target);
    fireEvent.mouseDown(target);
    fireEvent.mouseMove(target);
    fireEvent.mouseUp(target);
    fireEvent.wheel(target, { deltaY: 50 });
    expect(sessions.every((session) => session.send.mock.calls.length === 0)).toBe(true);
    expect(activate).not.toHaveBeenCalled();
    act(() => cleanup());
    expect(sessions).toHaveLength(4);
  });
});
