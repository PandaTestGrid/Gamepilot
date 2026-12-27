/** Bounded, owner-scoped keyboard plans. Never dispatches browser keyboard events. */
import { androidKeycode, androidMetaState } from '@/lib/input/android-keyboard';
import { createMappedPlan, type MappedVisual } from './mapped-plan';
import { createMappedActions } from '@/lib/input/mapped-actions';
import { createRealtimeInput, type RealtimeInputEvent } from '@/lib/input/realtime-input';
import { createInputOwner } from '@/lib/input/input-owner';
import { useDeviceStore } from '@/stores/device.store';
import { useGameProfileStore, type GameProfile } from '@/stores/gameProfile.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';

type Mode = 'mapped' | 'native';
interface Step {
  atMs: number;
  events: RealtimeInputEvent[];
  mapped?: { key: string; phase: 'down' | 'up' };
  contacts?: number;
  visual?: MappedVisual;
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}
function fields(value: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    throw new Error('Unknown keyboard_control field');
}
function integer(value: unknown, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) {
    throw new Error(`${label} must be an integer in 0..${max}`);
  }
  return value;
}
function nativeCode(key: string): number {
  let code: string;
  if (/^[a-z]$/i.test(key)) code = `Key${key.toUpperCase()}`;
  else if (/^[0-9]$/.test(key)) code = `Digit${key}`;
  else if (/^key[a-z]$/i.test(key)) code = `Key${key.slice(-1).toUpperCase()}`;
  else if (/^digit[0-9]$/i.test(key)) code = `Digit${key.slice(-1)}`;
  else if (/^f(?:[1-9]|1[0-2])$/i.test(key)) code = key.toUpperCase();
  else {
    const aliases: Readonly<Record<string, string>> = {
      ' ': 'Space',
      space: 'Space',
      enter: 'Enter',
      return: 'Enter',
      backspace: 'Backspace',
      delete: 'Backspace',
      del: 'Backspace',
      tab: 'Tab',
      escape: 'Escape',
      esc: 'Escape',
      home: 'Home',
      end: 'End',
      pageup: 'PageUp',
      pagedown: 'PageDown',
      insert: 'Insert',
      capslock: 'CapsLock',
      up: 'ArrowUp',
      down: 'ArrowDown',
      left: 'ArrowLeft',
      right: 'ArrowRight',
      ctrl: 'ControlLeft',
      control: 'ControlLeft',
      shift: 'ShiftLeft',
      alt: 'AltLeft',
      arrowup: 'ArrowUp',
      arrowdown: 'ArrowDown',
      arrowleft: 'ArrowLeft',
      arrowright: 'ArrowRight',
    };
    code = aliases[key.toLowerCase()] ?? key;
  }
  const result = androidKeycode({ code, key: '' });
  if (result === null) throw new Error(`Unsupported native key: ${key}`);
  return result;
}

/** Compile every logical transition (including slot allocation) before creating any transport. */
function compile(args: Record<string, unknown>, profile: GameProfile | null): { mode: Mode; steps: Step[] } {
  fields(record(args, 'args'), ['mode', 'events']);
  const mode = args.mode;
  if (mode !== 'mapped' && mode !== 'native') throw new Error('mode must be mapped or native');
  if (!Array.isArray(args.events) || args.events.length < 1 || args.events.length > 100) {
    throw new Error('events must contain 1..100 items');
  }
  if (mode === 'mapped' && !profile) throw new Error('Mapped keyboard control requires an active profile');
  const mappedPlan = mode === 'mapped' && profile ? createMappedPlan(profile) : null;
  const pressed = new Set<number>();
  let previousAt = 0;
  const steps: Step[] = [];
  for (const raw of args.events) {
    const item = record(raw, 'event');
    fields(item, mode === 'native' ? ['atMs', 'phase', 'key', 'keycode'] : ['atMs', 'phase', 'key']);
    const atMs = integer(item.atMs, 10_000, 'atMs');
    if (atMs < previousAt) throw new Error('events must be ordered by atMs');
    previousAt = atMs;
    const phase = item.phase;
    if (phase !== 'down' && phase !== 'up') throw new Error('phase must be down or up');
    const hasKey = Object.hasOwn(item, 'key');
    const hasCode = Object.hasOwn(item, 'keycode');
    if (hasKey === hasCode || (hasKey && (typeof item.key !== 'string' || item.key.length === 0))) {
      throw new Error('Each event requires exactly one valid key or native keycode');
    }
    const events: RealtimeInputEvent[] = [];
    if (mode === 'native') {
      const keycode = hasKey
        ? nativeCode(item.key as string)
        : integer(item.keycode, 2_147_483_647, 'keycode');
      if (phase === 'down' ? pressed.has(keycode) : !pressed.has(keycode)) {
        throw new Error(phase === 'down' ? 'Duplicate down' : 'Up requires a preceding down');
      }
      if (phase === 'down') pressed.add(keycode);
      else pressed.delete(keycode);
      const metastate = androidMetaState({
        shiftKey: pressed.has(59) || pressed.has(60),
        altKey: pressed.has(57) || pressed.has(58),
        ctrlKey: pressed.has(113) || pressed.has(114),
        metaKey: pressed.has(117) || pressed.has(118),
      });
      events.push({ type: 'key', phase, keycode, metastate, ...(phase === 'down' ? { repeat: 0 } : {}) });
      steps.push({ atMs, events });
    } else {
      if (!hasKey || !mappedPlan) throw new Error('Mapped events require key');
      const { key, visual, contacts } = mappedPlan(item.key as string, phase);
      steps.push({ atMs, events, mapped: { key, phase }, visual, contacts });
    }
  }
  return { mode, steps };
}

function cancelled(reason: string): Error {
  return new Error(`keyboard_control cancelled: ${reason}`);
}
function asError(error: unknown): Error {
  return error instanceof Error
    ? error
    : new Error(typeof error === 'string' ? error : 'Unknown keyboard_control failure');
}
function abortError(signal: AbortSignal): Error {
  return asError(signal.reason);
}
function delay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError(signal));
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const abort = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(abortError(signal));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export async function runKeyboardControl(
  args: Record<string, unknown>,
  signal?: AbortSignal,
  options: { readonly allowBackground?: boolean; readonly owner?: string } = {},
): Promise<string> {
  const deviceState = useDeviceStore.getState();
  const deviceId = deviceState.activeId;
  const device = deviceState.devices.find((item) => item.id === deviceId);
  const profileState = useGameProfileStore.getState();
  const profileId = profileState.activeId;
  const profile = profileState.profiles.find((item) => item.id === profileId) ?? null;
  const { mode, steps } = compile(args, profile);
  if (
    !device ||
    device.status !== 'connected' ||
    !['android', 'emulator', 'ios'].includes(device.kind)
  ) {
    throw new Error('需要连接 Android、模拟器或 iOS 设备才能回放');
  }
  if (device.kind === 'ios') {
    if (mode === 'native') throw new Error('iOS 不支持 Android 原生键盘事件，请使用映射触摸模式');
    if (steps.some((step) => (step.contacts ?? 0) > 1))
      throw new Error('iOS 当前仅支持单指回放，不能同时移动和按动作键');
  }
  const gate = (): string | null => {
    const current = useDeviceStore.getState();
    const target = current.devices.find((item) => item.id === deviceId);
    if (current.activeId !== deviceId || target?.status !== 'connected' || target.kind !== device.kind)
      return 'active device changed/disconnected';
    const profiles = useGameProfileStore.getState();
    if (
      profiles.activeId !== profileId ||
      (profiles.profiles.find((item) => item.id === profileId) ?? null) !== profile
    )
      return 'active profile snapshot changed';
    const ui = useUiStore.getState();
    if (useKeyboardMapStore.getState().editing || ui.recordMode !== 'off' || ui.recordActionMode)
      return 'screen recording/editing is active';
    if (!options.allowBackground && document.hidden) return 'window hidden';
    return null;
  };
  if (signal?.aborted) throw cancelled('signal aborted');
  const initialGate = gate();
  if (initialGate) throw cancelled(initialGate);
  const controller = new AbortController();
  const owner = options.owner ?? createInputOwner();
  const input =
    mode === 'native'
      ? options.owner
        ? createRealtimeInput(deviceId, owner)
        : createRealtimeInput(deviceId)
      : null;
  const mapped =
    mode === 'mapped' && profile
      ? options.owner
        ? createMappedActions(deviceId, profile, owner)
        : createMappedActions(deviceId, profile)
      : null;
  let visual: Step['visual'];
  const pulses = new Map<string, number>();
  const pulseTimers = new Set<ReturnType<typeof setTimeout>>();
  const publish = (): void => {
    if (!visual || mode !== 'mapped' || !profileId) return;
    const now = performance.now();
    for (const [key, end] of pulses) if (end <= now) pulses.delete(key);
    const keys = [...new Set([...visual.keys, ...pulses.keys()])];
    if (!keys.length && !visual.vector.dx && !visual.vector.dy) {
      useKeyboardMapStore.getState().clearAiFeedback(owner);
      return;
    }
    useKeyboardMapStore
      .getState()
      .setAiFeedback({ owner, deviceId, profileId, keys, vector: visual.vector });
  };
  const clearVisual = (): void => {
    for (const timer of pulseTimers) clearTimeout(timer);
    pulseTimers.clear();
    pulses.clear();
    useKeyboardMapStore.getState().clearAiFeedback(owner);
  };
  let closing: Promise<boolean> | undefined;
  const close = (): Promise<boolean> => (closing ??= input
    ? input.dispose()
    : mapped!.dispose().then(() => true));
  const abort = (reason: string): void => {
    if (controller.signal.aborted) return;
    controller.abort(cancelled(reason));
    clearVisual();
    // Dispose immediately even while a down is awaiting transport. Its release is ordered after that down.
    void close().catch(() => undefined);
  };
  const check = (): void => {
    if (controller.signal.aborted) throw controller.signal.reason;
  };
  const checkState = (): void => {
    const reason = gate();
    if (reason) abort(reason);
  };
  const onAbort = (): void => abort('signal aborted');
  const onBlur = (): void => {
    if (!options.allowBackground) abort('window blurred');
  };
  const subscriptions = [
    useDeviceStore.subscribe(checkState),
    useGameProfileStore.subscribe(checkState),
    useKeyboardMapStore.subscribe(checkState),
    useUiStore.subscribe(checkState),
  ];
  signal?.addEventListener('abort', onAbort, { once: true });
  window.addEventListener('blur', onBlur);
  document.addEventListener('visibilitychange', checkState);
  // Refresh the engine's owner lease without changing event timing. At most one heartbeat is queued.
  let heartbeatPending = false;
  const heartbeat = mapped ? setInterval(() => {
    if (heartbeatPending || controller.signal.aborted) return;
    heartbeatPending = true;
    void mapped.heartbeat().catch((error: unknown) => abort(`mapping heartbeat failed: ${asError(error).message}`))
      .finally(() => { heartbeatPending = false; });
  }, 250) : undefined;
  let executed = 0;
  let failure: Error | undefined;
  try {
    if (signal?.aborted) onAbort();
    checkState();
    check();
    const start = performance.now();
    for (const step of steps) {
      await delay(step.atMs - (performance.now() - start), controller.signal);
      check();
      if (step.mapped && mapped) {
        try {
          const result = await mapped[step.mapped.phase](step.mapped.key);
          if (result?.accepted === false) throw new Error(result.message);
        } catch (error) {
          throw new Error(`keyboard_control input send failed：${asError(error).message}`, { cause: error });
        }
        check();
      }
      for (const event of step.events) {
        check();
        const sent = await input!.send(event);
        check(); // Never resume old events after an in-flight down settles following cancellation.
        if (!sent) {
          // The transport stores the engine's real reason (scrcpy closed, pointer conflict…).
          const detail = useSessionStore.getState().error;
          throw new Error(`keyboard_control input send failed${detail ? `：${detail}` : ''}`);
        }
      }
      if (step.visual) {
        visual = step.visual;
        if (visual.tap) {
          pulses.set(visual.tap, performance.now() + 120);
          const timer = setTimeout(() => {
            pulseTimers.delete(timer);
            if (
              !controller.signal.aborted &&
              useKeyboardMapStore.getState().aiFeedback?.owner === owner
            )
              publish();
          }, 120);
          pulseTimers.add(timer);
        }
        publish();
      }
      executed += 1;
    }
  } catch (error) {
    failure = asError(error);
  } finally {
    if (heartbeat !== undefined) clearInterval(heartbeat);
    signal?.removeEventListener('abort', onAbort);
    window.removeEventListener('blur', onBlur);
    document.removeEventListener('visibilitychange', checkState);
    for (const unsubscribe of subscriptions) unsubscribe();
    try {
      if (!(await close()))
        failure = new Error(
          `keyboard_control cleanup failed: release returned false${failure ? `; ${failure.message}` : ''}`,
        );
    } catch (error) {
      failure = new Error(
        `keyboard_control cleanup failed: ${asError(error).message}${failure ? `; ${failure.message}` : ''}`,
      );
    }
  }
  if (failure) {
    clearVisual();
    throw failure;
  }
  if (visual) {
    visual = { keys: [], vector: { dx: 0, dy: 0 } };
    publish();
    if (!pulses.size) clearVisual();
  }
  return JSON.stringify({ mode, device: deviceId, eventsExecuted: executed });
}
