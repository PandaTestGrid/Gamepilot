import { act, fireEvent, render, renderHook } from '@testing-library/react';
import { useRef } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createRealtimeInput } from '@/lib/input/realtime-input';
import { useAndroidInputSurface } from '@/lib/input/use-android-input-surface';
import type { AndroidInputSurfaceOptions } from '@/lib/input/use-android-input-surface';

vi.mock('@/lib/input/realtime-input', () => ({ createRealtimeInput: vi.fn() }));

const sessions: ReturnType<typeof createRealtimeInput>[] = [];
const toCanvas = vi.fn((x: number, y: number, clamp: boolean): [number, number] | null => {
  if (!clamp && (x < 10 || x > 110 || y < 20 || y > 220)) return null;
  return [Math.max(0, Math.min(1, (x - 10) / 100)), Math.max(0, Math.min(1, (y - 20) / 200))];
});
const defaults: AndroidInputSurfaceOptions = { deviceId: 'android-1', enabled: true, toCanvas };
let target: HTMLDivElement;
const capture = vi.fn();
const releaseCapture = vi.fn();

function pointer(pointerId: number, overrides: Partial<ReactPointerEvent<HTMLElement>> = {}): ReactPointerEvent<HTMLElement> {
  return {
    pointerId, pointerType: 'touch', button: 0, buttons: 1,
    clientX: 35, clientY: 70, currentTarget: target, preventDefault: vi.fn(),
    ...overrides,
  } as unknown as ReactPointerEvent<HTMLElement>;
}

function wheel(deltaX: number, deltaY: number, deltaMode = 0, clientX = 35): WheelEvent {
  return new WheelEvent('wheel', { deltaX, deltaY, deltaMode, clientX, clientY: 70, cancelable: true, bubbles: true });
}

beforeEach(() => {
  vi.clearAllMocks();
  sessions.length = 0;
  target = document.createElement('div');
  target.setPointerCapture = capture;
  target.hasPointerCapture = vi.fn(() => true);
  target.releasePointerCapture = releaseCapture;
  vi.mocked(createRealtimeInput).mockImplementation(() => {
    const session = {
      owner: `owner-${sessions.length}`,
      send: vi.fn().mockResolvedValue(true), release: vi.fn().mockResolvedValue(true), dispose: vi.fn().mockResolvedValue(true),
    };
    sessions.push(session);
    return session;
  });
});

describe('useAndroidInputSurface', () => {
  it('maps independent touch and pen pointer IDs to local slots and preserves final up coordinates', () => {
    const hook = renderHook(() => useAndroidInputSurface(defaults));
    const handlers = hook.result.current;
    expect(handlers.onPointerDown(pointer(42))).toBe(true);
    expect(handlers.onPointerDown(pointer(900, { pointerType: 'pen', clientX: 85 }))).toBe(true);
    handlers.onPointerMove(pointer(42, { clientX: 60 }));
    handlers.onPointerUp(pointer(900, { pointerType: 'pen', clientX: 110, clientY: 220, buttons: 0 }));
    handlers.onPointerUp(pointer(42, { clientX: -50, clientY: 500, buttons: 0 }));
    expect(vi.mocked(sessions[0]!.send).mock.calls.map(([event]) => event)).toEqual([
      { type: 'touch', phase: 'down', pointerId: 0, x: 0.25, y: 0.25 },
      { type: 'touch', phase: 'down', pointerId: 1, x: 0.75, y: 0.25 },
      { type: 'touch', phase: 'move', pointerId: 0, x: 0.5, y: 0.25 },
      { type: 'touch', phase: 'up', pointerId: 1, x: 1, y: 1 },
      { type: 'touch', phase: 'up', pointerId: 0, x: 0, y: 1 },
    ]);
    expect(capture).toHaveBeenCalledWith(42);
    expect(releaseCapture).toHaveBeenCalledWith(900);
    handlers.onPointerDown(pointer(5));
    expect(sessions[0]!.send).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'down', pointerId: 0 }));
  });

  it('leaves mouse, non-primary pen button, black bars and disabled input to legacy', () => {
    const hook = renderHook((options) => useAndroidInputSurface(options), { initialProps: defaults });
    for (const method of ['onPointerDown', 'onPointerMove', 'onPointerUp', 'onPointerCancel'] as const) {
      expect(hook.result.current[method](pointer(1, { pointerType: 'mouse' }))).toBe(false);
    }
    expect(hook.result.current.onPointerDown(pointer(1, { pointerType: 'pen', button: 2 }))).toBe(false);
    expect(hook.result.current.onPointerDown(pointer(1, { clientX: 0 }))).toBe(false);
    hook.rerender({ ...defaults, enabled: false });
    const preventDefault = vi.fn();
    const event = pointer(1, { preventDefault });
    expect(hook.result.current.onPointerDown(event)).toBe(false);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(sessions[0]!.send).not.toHaveBeenCalled();
    expect(createRealtimeInput).toHaveBeenCalledTimes(1);
  });

  it.each(['cancel', 'lost-buttons', 'lost-capture'])('releases only the affected contact on %s', (reason) => {
    const { result } = renderHook(() => useAndroidInputSurface(defaults));
    result.current.onPointerDown(pointer(30));
    result.current.onPointerDown(pointer(40));
    if (reason === 'cancel') expect(result.current.onPointerCancel(pointer(30))).toBe(true);
    if (reason === 'lost-buttons') expect(result.current.onPointerMove(pointer(30, { buttons: 0 }))).toBe(true);
    if (reason === 'lost-capture') {
      const lost = new Event('lostpointercapture');
      Object.defineProperty(lost, 'pointerId', { value: 30 });
      target.dispatchEvent(lost);
    }
    expect(sessions[0]!.send).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'up', pointerId: 0 }));
    expect(result.current.onPointerMove(pointer(40))).toBe(true);
    expect(sessions[0]!.send).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'move', pointerId: 1 }));
    expect(result.current.onPointerUp(pointer(30))).toBe(false);
  });

  it.each(['blur', 'hidden', 'disable', 'device', 'unmount'])('cleans capture and original owner on %s', (reason) => {
    const hook = renderHook((options) => useAndroidInputSurface(options), { initialProps: defaults });
    hook.result.current.onPointerDown(pointer(1));
    hook.result.current.onPointerDown(pointer(2));
    act(() => {
      if (reason === 'blur') window.dispatchEvent(new Event('blur'));
      if (reason === 'hidden') {
        vi.spyOn(document, 'hidden', 'get').mockReturnValueOnce(true);
        document.dispatchEvent(new Event('visibilitychange'));
      }
      if (reason === 'disable') hook.rerender({ ...defaults, enabled: false });
      if (reason === 'device') hook.rerender({ ...defaults, deviceId: 'android-2' });
      if (reason === 'unmount') hook.unmount();
    });
    expect(releaseCapture).toHaveBeenCalledWith(1);
    expect(releaseCapture).toHaveBeenCalledWith(2);
    if (reason === 'blur' || reason === 'hidden') {
      expect(sessions[0]!.release).toHaveBeenCalledOnce();
      expect(hook.result.current.onPointerMove(pointer(1))).toBe(false);
      expect(hook.result.current.onPointerDown(pointer(3))).toBe(true);
      expect(sessions[0]!.send).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'down', pointerId: 0 }));
    } else {
      expect(sessions[0]!.dispose).toHaveBeenCalledOnce();
    }
    if (reason === 'device') {
      hook.result.current.onPointerDown(pointer(3));
      expect(createRealtimeInput).toHaveBeenLastCalledWith('android-2');
      expect(sessions[1]!.send).toHaveBeenCalledOnce();
    }
  });

  it('caps local slots at ten and consumes the entire excess pointer lifetime', () => {
    const { result } = renderHook(() => useAndroidInputSurface(defaults));
    for (let id = 1; id <= 11; id++) expect(result.current.onPointerDown(pointer(id))).toBe(true);
    expect(sessions[0]!.send).toHaveBeenCalledTimes(10);
    expect(result.current.onPointerMove(pointer(11))).toBe(true);
    expect(result.current.onPointerUp(pointer(11))).toBe(true);
    expect(sessions[0]!.send).toHaveBeenCalledTimes(10);
    expect(vi.mocked(sessions[0]!.send).mock.calls.map(([event]) => 'pointerId' in event ? event.pointerId : null))
      .toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('does not recreate the owner when the coordinate callback changes', () => {
    const hook = renderHook((options) => useAndroidInputSurface(options), { initialProps: defaults });
    hook.result.current.onPointerDown(pointer(1));
    hook.rerender({ ...defaults, toCanvas: () => [0.8, 0.9] });
    hook.result.current.onPointerUp(pointer(1));
    expect(createRealtimeInput).toHaveBeenCalledOnce();
    expect(sessions[0]!.send).toHaveBeenLastCalledWith({ type: 'touch', phase: 'up', pointerId: 0, x: 0.8, y: 0.9 });
  });

  it.each([
    [0, 25, -50, -0.25, 0.5],
    [1, 2, -3, -0.32, 0.48],
    [2, 1, -1, -1, 1],
    [0, 1000, -1000, -1, 1],
  ])('normalizes wheel mode %s with reversed direction and clamping', (mode, dx, dy, hx, vy) => {
    const { result } = renderHook(() => useAndroidInputSurface(defaults));
    const event = wheel(dx, dy, mode);
    result.current.onWheel(event);
    expect(event.defaultPrevented).toBe(true);
    expect(sessions[0]!.send).toHaveBeenLastCalledWith({ type: 'scroll', x: 0.25, y: 0.25, hscroll: hx, vscroll: vy });
  });

  it('does not prevent wheel over black bars or when disabled', () => {
    const hook = renderHook((options) => useAndroidInputSurface(options), { initialProps: defaults });
    const blackBar = wheel(0, 100, 0, 0);
    hook.result.current.onWheel(blackBar);
    expect(blackBar.defaultPrevented).toBe(false);
    hook.rerender({ ...defaults, enabled: false });
    const disabled = wheel(0, 100);
    hook.result.current.onWheel(disabled);
    expect(disabled.defaultPrevented).toBe(false);
    expect(sessions[0]!.send).not.toHaveBeenCalled();
  });

  it('binds a non-passive native wheel listener and avoids duplicate React delivery', () => {
    function Surface({ enabled }: { enabled: boolean }) {
      const ref = useRef<HTMLDivElement>(null);
      const handlers = useAndroidInputSurface({ ...defaults, enabled, wheelRef: ref });
      return <div ref={ref} data-testid="surface" onWheel={handlers.onWheel} />;
    }
    const view = render(<Surface enabled />);
    const element = view.getByTestId('surface');
    const event = wheel(0, 50);
    fireEvent(element, event);
    expect(event.defaultPrevented).toBe(true);
    expect(sessions[0]!.send).toHaveBeenCalledOnce();
    view.rerender(<Surface enabled={false} />);
    const disabled = wheel(0, 50);
    fireEvent(element, disabled);
    expect(disabled.defaultPrevented).toBe(false);
    expect(sessions[0]!.send).toHaveBeenCalledOnce();
  });
});
