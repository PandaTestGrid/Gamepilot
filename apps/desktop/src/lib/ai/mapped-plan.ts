import {
  DEFAULT_CAMERA_KEYS,
  DEFAULT_JOYSTICK_KEYS,
  normalizeDirectionKey,
  normalizeMappingKey,
  type DirectionKeys,
} from '@/lib/input/keyboard-mapping-keys';
import type { GameProfile } from '@/stores/gameProfile.store';

export interface MappedVisual {
  keys: string[];
  vector: { dx: number; dy: number };
  tap?: string;
}

function coordinate(value: number): void {
  if (!Number.isFinite(value) || value < 0 || value > 1)
    throw new Error('Invalid profile coordinate/radius');
}
const vectors = { up: [0, -1], left: [-1, 0], down: [0, 1], right: [1, 0] } as const;

/** Pure logical simulation: validate the entire plan before any mapping RPC is created. */
export function createMappedPlan(profile: GameProfile) {
  const movement = new Map<string, readonly [number, number]>();
  const camera = new Map<string, readonly [number, number]>();
  const buttons = new Set<string>();
  const used = new Set<string>();
  const directions = (keys: DirectionKeys, target: typeof movement): void => {
    for (const direction of Object.keys(vectors) as (keyof DirectionKeys)[]) {
      const raw = keys[direction];
      const key = typeof raw === 'string' ? normalizeDirectionKey(raw) : null;
      if (!key || used.has(key)) throw new Error('Invalid or duplicate profile mapping key');
      used.add(key);
      target.set(key, vectors[direction]);
    }
  };
  const joystickEnabled = profile.joystick.enabled !== false;
  coordinate(profile.joystick.centerX);
  coordinate(profile.joystick.centerY);
  coordinate(profile.joystick.radius);
  if (profile.joystick.radius < 0.001) throw new Error('Profile radius must be at least 0.001');
  if (profile.joystick.enabled !== undefined && typeof profile.joystick.enabled !== 'boolean')
    throw new Error('Invalid profile joystick enabled');
  if (joystickEnabled) {
    directions(profile.joystick.keys ?? DEFAULT_JOYSTICK_KEYS, movement);
    // Legacy profiles use arrow keys as movement aliases when no camera is configured.
    if (!profile.camera) {
      for (const direction of Object.keys(vectors) as (keyof DirectionKeys)[]) {
        const key = DEFAULT_CAMERA_KEYS[direction];
        used.add(key);
        movement.set(key, vectors[direction]);
      }
    }
  }
  if (profile.camera) {
    coordinate(profile.camera.centerX);
    coordinate(profile.camera.centerY);
    const sensitivity = profile.camera.sensitivity ?? 100;
    if (!Number.isFinite(sensitivity) || sensitivity < 10 || sensitivity > 200)
      throw new Error('Invalid profile camera sensitivity');
    directions(profile.camera.keys ?? DEFAULT_CAMERA_KEYS, camera);
  }
  for (const binding of profile.buttons ?? []) {
    const key = normalizeMappingKey(binding.key) ?? normalizeDirectionKey(binding.key);
    if (!key || used.has(key)) throw new Error('Invalid or duplicate profile mapping key');
    coordinate(binding.x);
    coordinate(binding.y);
    used.add(key);
    buttons.add(key);
  }
  const pressed = new Set<string>();
  const vector = (mapping: typeof movement) => {
    let dx = 0;
    let dy = 0;
    for (const key of pressed) {
      const value = mapping.get(key);
      if (value) { dx += value[0]; dy += value[1]; }
    }
    const length = Math.hypot(dx, dy);
    return length ? { dx: dx / length, dy: dy / length } : { dx: 0, dy: 0 };
  };
  return (rawKey: string, phase: 'down' | 'up'): { key: string; visual: MappedVisual; contacts: number } => {
    const key = normalizeMappingKey(rawKey) ?? normalizeDirectionKey(rawKey);
    if (!key || !used.has(key)) {
      const disabled = !joystickEnabled && Object.values(profile.joystick.keys ?? DEFAULT_JOYSTICK_KEYS)
        .some((value: unknown) => typeof value === 'string' && normalizeDirectionKey(value) === key);
      throw new Error(disabled ? 'Profile joystick is disabled' : `Unmapped key: ${rawKey}`);
    }
    if (phase === 'down' ? pressed.has(key) : !pressed.has(key))
      throw new Error(phase === 'down' ? 'Duplicate down' : 'Up requires a preceding down');
    if (phase === 'down') pressed.add(key);
    else pressed.delete(key);
    const keys = [...pressed].filter((held) => buttons.has(held));
    const buttonLimit = profile.camera ? 8 : 9;
    if (keys.length > buttonLimit) throw new Error(`At most ${buttonLimit} action contacts`);
    const movementVector = vector(movement);
    // Camera contacts can survive opposite directions until every camera key is released.
    const cameraHeld = [...pressed].some((held) => camera.has(held));
    const contacts = keys.length + Number(Boolean(movementVector.dx || movementVector.dy))
      + Number(cameraHeld);
    if (contacts > 10) throw new Error('At most 10 mapping contacts');
    return {
      key,
      contacts,
      visual: {
        keys,
        vector: movementVector,
        ...(phase === 'down' && buttons.has(key) ? { tap: key } : {}),
      },
    };
  };
}
