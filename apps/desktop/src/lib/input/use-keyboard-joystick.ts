/** Keyboard joystick (WASD/arrows) and profile button bindings (press = touch down). */
import { useEffect, useMemo, useRef } from 'react';

import { DEFAULT_CAMERA_KEYS, DEFAULT_JOYSTICK_KEYS, normalizeMappingKey } from '@/lib/input/keyboard-mapping-keys';
import { listenMappedKeyboard } from './listen-mapped-keyboard';
import { createRealtimeInput } from '@/lib/input/realtime-input';
import { deviceTouch } from '@/lib/rpc';
import { useSessionStore } from '@/stores/session.store';
import { supportsKeyboardMapping } from '@/lib/device/device-kinds';
import { useDeviceStore } from '@/stores/device.store';
import { useGameProfileStore, type GameProfile, type KeyBinding } from '@/stores/gameProfile.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';
import { useActionModelStore } from '@/stores/actionModel.store';
import { useTargetScreenEditStore } from '@/stores/targetScreenEdit.store';

const EMPTY_BUTTONS: readonly KeyBinding[] = [];
// A single-screen pane may be mounted more than once in the same window.
const claimedKeyDowns = new WeakSet<KeyboardEvent>();

interface JoystickKeyOptions {
  /** 键位 → 摇杆方向（默认 W/A/S/D，可在档案里改） */
  readonly vectors: ReadonlyMap<string, { readonly dx: number; readonly dy: number }>;
  /** 交给镜头用的键（配了镜头时；不再进摇杆） */
  readonly cameraKeys: ReadonlySet<string>;
}

/** 从档案里读摇杆键位；没配镜头时方向键仍当移动（保持旧行为）。 */
function buildKeyOptions(profile: GameProfile | null): JoystickKeyOptions {
  const keys = { ...DEFAULT_JOYSTICK_KEYS, ...(profile?.joystick?.keys ?? {}) };
  const vectors = new Map<string, { dx: number; dy: number }>([
    [keys.up, { dx: 0, dy: -1 }],
    [keys.left, { dx: -1, dy: 0 }],
    [keys.down, { dx: 0, dy: 1 }],
    [keys.right, { dx: 1, dy: 0 }],
  ]);
  const cameraKeys = new Set<string>();
  if (profile?.camera) {
    for (const key of Object.values({ ...DEFAULT_CAMERA_KEYS, ...(profile.camera.keys ?? {}) })) {
      cameraKeys.add(key);
    }
  } else {
    vectors.set('arrowup', { dx: 0, dy: -1 });
    vectors.set('arrowleft', { dx: -1, dy: 0 });
    vectors.set('arrowdown', { dx: 0, dy: 1 });
    vectors.set('arrowright', { dx: 1, dy: 0 });
  }
  // Keep geometry/key preferences persisted, but do not claim or dispatch movement keys.
  if (profile?.joystick.enabled === false) vectors.clear();
  return { vectors, cameraKeys };
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  return Boolean(target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'));
}

/** Keep visual action state tied to physical keys, not asynchronous touch lifetimes. */
function createPressedActions() {
  const keys = new Map<string, string>();
  const publish = (): void => {
    useKeyboardMapStore.getState().setPressedKeys([...new Set(keys.values())]);
  };
  return {
    add(identity: string, key: string): void {
      keys.set(identity, key);
      publish();
    },
    delete(identity: string): void {
      if (keys.delete(identity)) publish();
    },
    clear(): void {
      // A dormant duplicate hook must not clear the active hook's visual state.
      if (keys.size === 0) return;
      keys.clear();
      publish();
    },
  };
}

interface Contact {
  /** null identifies the joystick; action contacts use the physical key identity. */
  readonly owner: string | null;
  readonly x: number;
  readonly y: number;
  released: boolean;
  ready: boolean;
  started: boolean;
  revision: number;
}

interface RealtimeContact {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
}

/** Android uses one owner, with joystick 0 and independently released action slots 1..9. */
function listenRealtimeKeyboard(
  deviceId: string,
  buttons: readonly KeyBinding[],
  center: { readonly x: number; readonly y: number },
  radius: number,
  options: JoystickKeyOptions,
): () => void {
  let input = createRealtimeInput(deviceId);
  const pressed = new Set<string>();
  const actions = new Map<string, RealtimeContact>();
  const pressedActions = createPressedActions();
  const slots = new Set<number>();
  let joystick: RealtimeContact | null = null;
  let disposed = false;
  let generation = 0;
  const freeSlot = (pointerId: number, epoch: number): void => {
    if (epoch === generation) slots.delete(pointerId);
  };

  const send = (phase: 'down' | 'move' | 'up', contact: RealtimeContact): Promise<boolean> =>
    input.send({ type: 'touch', phase, ...contact });

  const apply = (): void => {
    let dx = 0;
    let dy = 0;
    for (const key of pressed) {
      const vector = options.vectors.get(key);
      if (vector) {
        dx += vector.dx;
        dy += vector.dy;
      }
    }
    const length = Math.hypot(dx, dy);
    if (length === 0) {
      if (joystick) void send('up', joystick);
      joystick = null;
      useKeyboardMapStore.getState().setVector({ dx: 0, dy: 0 });
      return;
    }
    const nx = dx / length;
    const ny = dy / length;
    useKeyboardMapStore.getState().setVector({ dx: nx, dy: ny });
    if (!joystick) {
      joystick = { pointerId: 0, x: center.x, y: center.y };
      void send('down', joystick);
    }
    joystick = {
      pointerId: 0,
      x: Math.min(1, Math.max(0, center.x + nx * radius)),
      y: Math.min(1, Math.max(0, center.y + ny * radius)),
    };
    void send('move', joystick);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    // The action model owns the device while it runs; a second owner on the same
    // joystick pointer is what makes movement look duplicated/jittery.
    if (useActionModelStore.getState().running) return;
    if (
      disposed ||
      claimedKeyDowns.has(event) ||
      isEditableTarget(event.target) ||
      event.repeat ||
      event.isComposing ||
      event.metaKey
    )
      return;
    const rawKey = event.key.toLowerCase();
    if ((event.ctrlKey && rawKey !== 'control') || (event.altKey && rawKey !== 'alt')) return;
    if (options.cameraKeys.has(rawKey)) return;
    if (options.vectors.has(rawKey)) {
      event.preventDefault();
      claimedKeyDowns.add(event);
      if (!pressed.has(rawKey)) {
        pressed.add(rawKey);
        apply();
      }
      return;
    }
    const key = normalizeMappingKey(rawKey);
    const binding = key === null ? undefined : buttons.find((item) => normalizeMappingKey(item.key) === key);
    if (!binding || key === null) return;
    event.preventDefault();
    claimedKeyDowns.add(event);
    const identity = event.code || key;
    if (actions.has(identity)) return;
    const pointerId = Array.from({ length: 9 }, (_, index) => index + 1).find((slot) => !slots.has(slot));
    if (pointerId === undefined) {
      useSessionStore.setState({ error: '键盘映射触点不足：最多同时使用 9 个动作触点（摇杆保留触点 0）' });
      return;
    }
    const contact = { pointerId, x: binding.x, y: binding.y };
    // 按住键盘 = 按住这个触点，松开键盘才抬起（短按长按都由用户自己的手感决定）
    actions.set(identity, contact);
    pressedActions.add(identity, key);
    slots.add(pointerId);
    void send('down', contact);
  };

  const onKeyUp = (event: KeyboardEvent): void => {
    const rawKey = event.key.toLowerCase();
    if (options.cameraKeys.has(rawKey)) return;
    if (options.vectors.has(rawKey)) {
      if (pressed.delete(rawKey)) {
        event.preventDefault();
        apply();
      }
      return;
    }
    const identity = event.code || normalizeMappingKey(rawKey);
    if (identity === null || !actions.has(identity)) return;
    event.preventDefault();
    const contact = actions.get(identity);
    actions.delete(identity);
    pressedActions.delete(identity);
    if (contact) {
      const epoch = generation;
      void send('up', contact).then(() => freeSlot(contact.pointerId, epoch));
    }
  };
  const releaseAll = (): void => {
    generation += 1;
    if (pressed.size > 0 || joystick) {
      useKeyboardMapStore.getState().setVector({ dx: 0, dy: 0 });
    }
    pressed.clear();
    actions.clear();
    pressedActions.clear();
    slots.clear();
    joystick = null;
    // dispose cancels unsent normal events, then releases this owner's contacts only.
    void input.dispose();
    if (!disposed) input = createRealtimeInput(deviceId);
  };
  const onVisibilityChange = (): void => {
    if (document.hidden) releaseAll();
  };
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', releaseAll);
  document.addEventListener('visibilitychange', onVisibilityChange);
  return () => {
    disposed = true;
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', releaseAll);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    releaseAll();
  };
}

export function useKeyboardJoystick(): void {
  const enabled = useKeyboardMapStore((state) => state.enabled);
  const editing = useKeyboardMapStore((state) => state.editing);
  const center = useKeyboardMapStore((state) => state.center);
  const radius = useKeyboardMapStore((state) => state.radius);
  const activeId = useDeviceStore((state) => state.activeId);
  const targetEditing = useTargetScreenEditStore((state) => activeId !== null && state.deviceId === activeId);
  const realtime = useDeviceStore((state) => {
    const device = state.devices.find((item) => item.id === state.activeId);
    return device?.kind === 'android' || device?.kind === 'emulator';
  });
  // PC 本机窗口不支持键盘映射：整段映射运行时不启动（不吃键、不发 touch、不显示轮盘）
  const mappingUnsupported = useDeviceStore((state) => {
    const device = state.devices.find((item) => item.id === state.activeId);
    return device ? !supportsKeyboardMapping(device.kind) : false;
  });
  const profile = useGameProfileStore(
    (state) => state.profiles.find((item) => item.id === state.activeId) ?? null,
  );
  const buttons = profile?.buttons ?? EMPTY_BUTTONS;
  // 摇杆方向键可改；配了镜头时方向键交给「镜头」用（见 use-camera-keyboard）。
  const options = useMemo(() => buildKeyOptions(profile), [profile]);
  // Preserve ordering across effect restarts: an old up must precede the next down.
  const queues = useRef(new Map<string, Promise<void>>());

  useEffect(() => {
    if (!enabled || editing || targetEditing || !activeId || mappingUnsupported) {
      return;
    }
    if (realtime && profile) return listenMappedKeyboard(activeId, profile);
    if (realtime)
      return listenRealtimeKeyboard(activeId, buttons, { x: center.x, y: center.y }, radius, options);
    let disposed = false;
    const pressed = new Set<string>();
    const holding = new Map<string, KeyBinding>();
    const pressedActions = createPressedActions();
    // The engine has ONE touch slot: never model simultaneous action/joystick contacts.
    let active: Contact | null = null;

    const enqueue = (operation: () => Promise<unknown>): void => {
      const queue = queues.current;
      const pending = (queue.get(activeId) ?? Promise.resolve())
        .then(operation)
        .then(() => undefined)
        .catch(() => undefined);
      queue.set(activeId, pending);
      void pending.then(() => {
        if (queue.get(activeId) === pending) {
          queue.delete(activeId);
        }
      });
    };

    const down = (owner: string | null, x: number, y: number): Contact => {
      const contact: Contact = { owner, x, y, released: false, ready: false, started: false, revision: 0 };
      enqueue(async () => {
        // Cleanup may happen before this operation even starts.
        if (contact.released || disposed) {
          return;
        }
        // Even a rejected down may have reached the device; always pair it with up.
        contact.started = true;
        await deviceTouch(activeId, 'down', x, y);
        contact.ready = true;
      });
      return contact;
    };

    const up = (contact: Contact): void => {
      if (contact.released) {
        return;
      }
      contact.released = true;
      enqueue(async () => {
        if (contact.started) {
          await deviceTouch(activeId, 'up', contact.x, contact.y);
        }
      });
    };

    const releaseActive = (): void => {
      if (active) {
        up(active);
        active = null;
      }
      useKeyboardMapStore.getState().setVector({ dx: 0, dy: 0 });
    };

    const apply = (): void => {
      if (disposed) {
        return;
      }
      // Map insertion order gives the most recently pressed button the touch slot.
      const latest = [...holding.entries()].at(-1);
      if (latest) {
        const [owner, binding] = latest;
        if (active?.owner !== owner) {
          releaseActive();
          active = down(owner, binding.x, binding.y);
        }
        return;
      }
      if (active && active.owner !== null) {
        releaseActive();
      }
      let dx = 0;
      let dy = 0;
      for (const key of pressed) {
        const vector = options.vectors.get(key);
        if (vector) {
          dx += vector.dx;
          dy += vector.dy;
        }
      }
      if (dx === 0 && dy === 0) {
        releaseActive();
        return;
      }
      const length = Math.hypot(dx, dy);
      const nx = dx / length;
      const ny = dy / length;
      const x = Math.min(1, Math.max(0, center.x + nx * radius));
      const y = Math.min(1, Math.max(0, center.y + ny * radius));
      useKeyboardMapStore.getState().setVector({ dx: nx, dy: ny });
      active ??= down(null, center.x, center.y);
      const contact = active;
      const revision = ++contact.revision;
      enqueue(async () => {
        // A delayed down must not resurrect a released/stale direction.
        if (!disposed && !contact.released && contact.ready && contact.revision === revision) {
          await deviceTouch(activeId, 'move', x, y);
        }
      });
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (isEditableTarget(event.target) || event.repeat || event.isComposing || event.metaKey) {
        return;
      }
      const rawKey = event.key.toLowerCase();
      // Bindings are single keys, not browser/system shortcut chords.
      if ((event.ctrlKey && rawKey !== 'control') || (event.altKey && rawKey !== 'alt')) {
        return;
      }
      if (options.cameraKeys.has(rawKey)) return;
      if (options.vectors.has(rawKey)) {
        event.preventDefault();
        if (!pressed.has(rawKey)) {
          pressed.add(rawKey);
          apply();
        }
        return;
      }
      const key = normalizeMappingKey(rawKey);
      const binding =
        key === null ? undefined : buttons.find((item) => normalizeMappingKey(item.key) === key);
      if (!binding || key === null) {
        return;
      }
      event.preventDefault();
      const identity = event.code || key;
      if (holding.has(identity)) {
        return;
      }
      pressedActions.add(identity, key);
      holding.set(identity, binding);
      apply();
    };

    const onKeyUp = (event: KeyboardEvent): void => {
      const rawKey = event.key.toLowerCase();
      if (options.cameraKeys.has(rawKey)) return;
      if (options.vectors.has(rawKey)) {
        if (pressed.delete(rawKey)) {
          event.preventDefault();
          apply();
        }
        return;
      }
      const identity = event.code || normalizeMappingKey(rawKey);
      if (identity === null || !holding.has(identity)) {
        return;
      }
      event.preventDefault();
      holding.delete(identity);
      pressedActions.delete(identity);
      apply();
    };

    const releaseAll = (): void => {
      pressed.clear();
      holding.clear();
      pressedActions.clear();
      releaseActive();
    };
    const onVisibilityChange = (): void => {
      if (document.hidden) {
        releaseAll();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseAll);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      disposed = true;
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseAll);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      releaseAll();
    };
  }, [activeId, buttons, center.x, center.y, editing, enabled, mappingUnsupported, radius, realtime, options, profile, targetEditing]);
}
