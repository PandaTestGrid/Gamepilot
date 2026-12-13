/**
 * 示范数据采集的纯逻辑：把「此刻按住的键 / 摇杆方向」变成 GameScaling 动作串。
 *
 * 采集时按固定间隔取一次画面，动作取该间隔内**持续按住**的键：
 * 6 组相同，表示这 200ms 内保持不动（不是连点 6 次）。
 */
import { actionKeyToMappingKey, mappingKeyToActionToken } from '@/lib/ai/gamescaling';
import { isMovementKey, normalizeMappingKey } from '@/lib/input/keyboard-mapping-keys';
import type { KeyBinding } from '@/stores/gameProfile.store';

export interface CapturedState {
  /** 物理按住的键（小写，如 w / j） */
  readonly keys: readonly string[];
  /** 摇杆方向（-1..1） */
  readonly vector: { readonly dx: number; readonly dy: number };
}

/** 按住的移动键 → 归一化方向（无方向返回 0,0）。 */
const KEY_VECTORS: Readonly<Record<string, readonly [number, number]>> = {
  w: [0, -1],
  a: [-1, 0],
  s: [0, 1],
  d: [1, 0],
  arrowup: [0, -1],
  arrowleft: [-1, 0],
  arrowdown: [0, 1],
  arrowright: [1, 0],
};

export function keysToVector(keys: readonly string[]): { dx: number; dy: number } {
  let dx = 0;
  let dy = 0;
  for (const key of keys) {
    const vector = KEY_VECTORS[key.toLowerCase()];
    if (vector) {
      dx += vector[0];
      dy += vector[1];
    }
  }
  const length = Math.hypot(dx, dy);
  return length ? { dx: dx / length, dy: dy / length } : { dx: 0, dy: 0 };
}

/** 摇杆方向 → 按键（斜向取两个键，与执行层一致）。 */
export function vectorToKeys(vector: { readonly dx: number; readonly dy: number }): string[] {
  if (!vector.dx && !vector.dy) return [];
  const keys: string[] = [];
  if (vector.dy < 0) keys.push('w');
  if (vector.dy > 0) keys.push('s');
  if (vector.dx < 0) keys.push('a');
  if (vector.dx > 0) keys.push('d');
  return keys;
}

/** 键 → 模型 token（优先用按钮上配置的「模型键」）。 */
export function keyToToken(key: string, buttons: readonly KeyBinding[]): string | null {
  const raw = key.toLowerCase();
  if (isMovementKey(raw)) return raw.toUpperCase();
  const normalized = normalizeMappingKey(raw);
  if (normalized === null) return null;
  const binding = buttons.find((item) => normalizeMappingKey(item.key) === normalized);
  if (!binding) return null;
  const explicit = binding.modelKey?.trim();
  return explicit || mappingKeyToActionToken(binding.key);
}

/** 一帧的示范动作：`<|action_start|>0 0 0 ; g ; g ; g ; g ; g ; g<|action_end|>`。 */
export function capturedAction(state: CapturedState, buttons: readonly KeyBinding[]): string {
  const held = [...state.keys, ...vectorToKeys(state.vector)];
  const tokens: string[] = [];
  for (const key of held) {
    const token = keyToToken(key, buttons);
    if (token && !tokens.includes(token)) tokens.push(token);
  }
  const group = tokens.join(' ');
  return `<|action_start|>0 0 0 ; ${Array.from({ length: 6 }, () => group).join(' ; ')}<|action_end|>`;
}

/** 模型 token 能否被执行层还原成按键（用于提示「这个键不会被记录成动作」）。 */
export function tokenIsPlayable(token: string): boolean {
  return actionKeyToMappingKey(token) !== null || /^[A-Z]$/.test(token);
}
