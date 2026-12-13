/** Owner-scoped Android touch/pen input. Mouse stays on the legacy recording/gesture path. */
import { useCallback, useEffect, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent, RefObject, WheelEvent as ReactWheelEvent } from 'react';

import { createRealtimeInput } from '@/lib/input/realtime-input';
import type { RealtimeInput } from '@/lib/input/realtime-input';

type PointerInput = ReactPointerEvent<HTMLElement>;
type WheelInput = ReactWheelEvent<HTMLElement> | WheelEvent;
type Point = [number, number];

export interface AndroidInputSurfaceOptions {
  readonly deviceId: string;
  /** Lead decides active Android control, excluding editing and recording. */
  readonly enabled: boolean;
  readonly toCanvas: (clientX: number, clientY: number, clamp: boolean) => Point | null;
  /** Prefer this native passive:false binding over React onWheel. Do not need both. */
  readonly wheelRef?: RefObject<HTMLElement | null>;
}

export interface AndroidInputSurface {
  /** true means consumed: do not also execute legacy pointer handling. Mouse always returns false. */
  readonly onPointerDown: (event: PointerInput) => boolean;
  readonly onPointerMove: (event: PointerInput) => boolean;
  readonly onPointerUp: (event: PointerInput) => boolean;
  readonly onPointerCancel: (event: PointerInput) => boolean;
  /** Use directly only without wheelRef; native + React delivery is deduplicated defensively. */
  readonly onWheel: (event: WheelInput) => void;
}

interface Contact {
  readonly slot: number;
  readonly target: HTMLElement;
  readonly lostCapture: (event: PointerEvent) => void;
  point: Point;
}

interface Session {
  readonly deviceId: string;
  readonly input: RealtimeInput;
  readonly contacts: Map<number, Contact>;
  readonly excess: Set<number>;
  readonly finish: (pointerId: number, point?: Point) => boolean;
}

const isTouchPointer = (event: PointerInput): boolean =>
  event.pointerType === 'touch' || event.pointerType === 'pen';

export function useAndroidInputSurface({
  deviceId,
  enabled,
  toCanvas,
  wheelRef,
}: AndroidInputSurfaceOptions): AndroidInputSurface {
  // Session creation/disposal belongs to effects, not render (including StrictMode retries).
  const sessionRef = useRef<Session | null>(null);
  const seenWheels = useRef(new WeakSet<Event>());

  useEffect(() => {
    if (!enabled || !deviceId) return;
    const input = createRealtimeInput(deviceId);
    const contacts = new Map<number, Contact>();
    const excess = new Set<number>();
    const detach = (pointerId: number, contact: Contact): void => {
      contact.target.removeEventListener('lostpointercapture', contact.lostCapture);
      try {
        if (contact.target.hasPointerCapture(pointerId)) contact.target.releasePointerCapture(pointerId);
      } catch {
        // Capture may already be gone when the viewport is removed or focus changes.
      }
    };
    const finish = (pointerId: number, point?: Point): boolean => {
      const contact = contacts.get(pointerId);
      if (!contact) return false;
      contacts.delete(pointerId);
      detach(pointerId, contact);
      const [x, y] = point ?? contact.point;
      void input.send({ type: 'touch', phase: 'up', pointerId: contact.slot, x, y });
      return true;
    };
    const clear = (): void => {
      for (const [pointerId, contact] of contacts) detach(pointerId, contact);
      contacts.clear();
      excess.clear();
    };
    const release = (): void => {
      clear();
      void input.release();
    };
    const visibility = (): void => {
      if (document.hidden) release();
    };
    const session: Session = { deviceId, input, contacts, excess, finish };
    sessionRef.current = session;
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      if (sessionRef.current === session) sessionRef.current = null;
      window.removeEventListener('blur', release);
      document.removeEventListener('visibilitychange', visibility);
      clear();
      // dispose cancels queued moves/downs and releases this owner on its original device.
      void input.dispose();
    };
  }, [deviceId, enabled]);

  const onPointerDown = (event: PointerInput): boolean => {
    const session = sessionRef.current;
    if (!enabled || !isTouchPointer(event) || event.button !== 0 || session?.deviceId !== deviceId) return false;
    if (session.contacts.has(event.pointerId) || session.excess.has(event.pointerId)) return true;
    const point = toCanvas(event.clientX, event.clientY, false);
    if (!point) return false;
    event.preventDefault();
    const used = new Set([...session.contacts.values()].map((contact) => contact.slot));
    const slot = Array.from({ length: 10 }, (_, index) => index).find((index) => !used.has(index));
    // Consume excess contacts rather than leaking an eleventh finger into legacy single-touch.
    if (slot === undefined) {
      session.excess.add(event.pointerId);
      return true;
    }
    const pointerId = event.pointerId;
    const target = event.currentTarget;
    const lostCapture = (lost: PointerEvent): void => {
      if (lost.pointerId === pointerId) session.finish(pointerId);
    };
    session.contacts.set(pointerId, { slot, point, target, lostCapture });
    target.addEventListener('lostpointercapture', lostCapture);
    try {
      target.setPointerCapture(pointerId);
    } catch {
      // Synthetic events / detached elements need not support capture; lifecycle cleanup remains.
    }
    const [x, y] = point;
    void session.input.send({ type: 'touch', phase: 'down', pointerId: slot, x, y });
    return true;
  };

  const onPointerMove = (event: PointerInput): boolean => {
    const session = sessionRef.current;
    if (!enabled || !isTouchPointer(event) || session?.deviceId !== deviceId) return false;
    if (session.excess.has(event.pointerId)) {
      event.preventDefault();
      if (event.buttons === 0) session.excess.delete(event.pointerId);
      return true;
    }
    const contact = session.contacts.get(event.pointerId);
    if (!contact) return false;
    event.preventDefault();
    const point = toCanvas(event.clientX, event.clientY, true) ?? contact.point;
    if (event.buttons === 0) return session.finish(event.pointerId, point);
    contact.point = point;
    const [x, y] = point;
    void session.input.send({ type: 'touch', phase: 'move', pointerId: contact.slot, x, y });
    return true;
  };

  const endPointer = (event: PointerInput): boolean => {
    const session = sessionRef.current;
    if (!enabled || !isTouchPointer(event) || session?.deviceId !== deviceId) return false;
    if (session.excess.delete(event.pointerId)) {
      event.preventDefault();
      return true;
    }
    if (!session.contacts.has(event.pointerId)) return false;
    event.preventDefault();
    // Always send final coordinates, even when there was no intervening move event.
    return session.finish(event.pointerId, toCanvas(event.clientX, event.clientY, true) ?? undefined);
  };

  const onWheel = useCallback((event: WheelInput): void => {
    const session = sessionRef.current;
    if (!enabled || session?.deviceId !== deviceId) return;
    const point = toCanvas(event.clientX, event.clientY, false);
    if (!point) return;
    const native = 'nativeEvent' in event ? event.nativeEvent : event;
    if (seenWheels.current.has(native)) return;
    seenWheels.current.add(native);
    event.preventDefault();
    const target = event.currentTarget;
    const rect = target instanceof HTMLElement ? target.getBoundingClientRect() : null;
    // DOM deltaMode: pixels=0, lines=1 (16 CSS px), pages=2 (viewport extent).
    // 100 CSS px is one scrcpy scroll unit; each packet saturates to [-1, 1].
    const scaleX = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? (rect?.width || window.innerWidth) : 1;
    const scaleY = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? (rect?.height || window.innerHeight) : 1;
    const normalize = (delta: number, scale: number): number =>
      Number.isFinite(delta) ? Math.max(-1, Math.min(1, -delta * scale / 100)) : 0;
    const hscroll = normalize(event.deltaX, scaleX);
    const vscroll = normalize(event.deltaY, scaleY);
    if (hscroll === 0 && vscroll === 0) return;
    const [x, y] = point;
    void session.input.send({ type: 'scroll', x, y, hscroll, vscroll });
  }, [deviceId, enabled, toCanvas]);

  useEffect(() => {
    const element = wheelRef?.current;
    if (!element || !enabled) return;
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [enabled, onWheel, wheelRef]);

  return { onPointerDown, onPointerMove, onPointerUp: endPointer, onPointerCancel: endPointer, onWheel };
}
