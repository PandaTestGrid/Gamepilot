/**
 * 回放用：把录下来的动作串按**当前**键位映射解释成人能看懂的名字。
 *
 * 录的数据里只有模型 token（W/LB…）；换过键位后，token 对应的按钮可能变了，
 * 所以这里一律用当前档案解释，并在映射图上高亮真正按下的按键。
 */
import { parseAction } from '@/lib/ai/gamescaling';
import { isMovementKey, normalizeMappingKey } from '@/lib/input/keyboard-mapping-keys';
import type { KeyBinding } from '@/stores/gameProfile.store';

export interface DecodedAction {
  readonly mouse: readonly [number, number, number] | null;
  /** 每组按键名字，例如 ["前进", "前进 + 普攻"] */
  readonly labels: string[];
  /** 该帧按住的映射键（给映射图高亮用） */
  readonly keys: string[];
  readonly vector: { dx: number; dy: number };
}

const DIRECTION_VECTORS: Readonly<Record<string, readonly [number, number]>> = {
  w: [0, -1],
  a: [-1, 0],
  s: [0, 1],
  d: [1, 0],
  arrowup: [0, -1],
  arrowleft: [-1, 0],
  arrowdown: [0, 1],
  arrowright: [1, 0],
};

const DIRECTION: Readonly<Record<string, string>> = {
  w: '前进',
  a: '左移',
  s: '后退',
  d: '右移',
  arrowup: '前进',
  arrowleft: '左移',
  arrowdown: '后退',
  arrowright: '右移',
};

/** 单个 token → { 显示名, 映射键 }；无法识别时返回 null。 */
export function describeToken(
  token: string,
  buttons: readonly KeyBinding[],
): { label: string; key: string } | null {
  const text = token.trim();
  if (!text) return null;
  const lower = text.toLowerCase();
  if (DIRECTION[lower] && isMovementKey(lower)) return { label: DIRECTION[lower], key: lower };
  const explicit = buttons.find((item) => item.modelKey?.trim() === text);
  if (explicit) return { label: explicit.label.trim() || explicit.key, key: explicit.key };
  // 单字母 token：先看是不是某个已映射的按键（如 K → 跳跃），再退回方向/字母。
  if (/^[a-z]$/i.test(text)) {
    const letter = text.toLowerCase();
    const bound = buttons.find((item) => normalizeMappingKey(item.key) === letter);
    if (bound) return { label: bound.label.trim() || bound.key, key: bound.key };
    return { label: DIRECTION[letter] ?? text.toUpperCase(), key: letter };
  }
  const key = lower;
  const binding = buttons.find((item) => normalizeMappingKey(item.key) === normalizeMappingKey(key));
  if (binding) return { label: binding.label.trim() || binding.key, key: binding.key };
  return { label: text, key: '' };
}

export function decodeAction(action: string, buttons: readonly KeyBinding[]): DecodedAction {
  const parsed = parseAction(action);
  const labels: string[] = [];
  const keys = new Set<string>();
  let dx = 0;
  let dy = 0;
  for (const group of parsed.steps) {
    const names: string[] = [];
    for (const token of group) {
      const described = describeToken(token, buttons);
      if (!described) continue;
      if (!names.includes(described.label)) names.push(described.label);
      if (!described.key) continue;
      keys.add(described.key);
      const vector = DIRECTION_VECTORS[described.key];
      if (vector) {
        dx += vector[0];
        dy += vector[1];
      }
    }
    labels.push(names.join(' + '));
  }
  const length = Math.hypot(dx, dy);
  return {
    mouse: parsed.mouse,
    labels,
    keys: [...keys],
    vector: length ? { dx: dx / length, dy: dy / length } : { dx: 0, dy: 0 },
  };
}
