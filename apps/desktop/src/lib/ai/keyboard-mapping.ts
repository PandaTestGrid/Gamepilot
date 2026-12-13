import { normalizeMappingKey } from '@/lib/input/keyboard-mapping-keys';
import { useGameProfileStore, type KeyBinding } from '@/stores/gameProfile.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} 必须是对象`);
  return value as Record<string, unknown>;
}
function coordinate(value: unknown, label: string, min = 0, max = 1): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    throw new Error(`${label} 必须是 ${min}..${max} 有限数`);
  return value;
}
function key(value: unknown): string {
  if (typeof value !== 'string') throw new Error('key 必须是字符串');
  const normalized = normalizeMappingKey(value);
  if (!normalized) throw new Error(`不支持的动作按键 ${value}；WASD/方向键保留给摇杆`);
  return normalized;
}
/** Validate the whole patch before changing any persisted mapping or enabling input. */ export function saveKeyboardMapping(
  args: Record<string, unknown>,
): string {
  const allowed = new Set(['name', 'buttons', 'removeKeys', 'replace', 'joystick', 'enabled']);
  if (Object.keys(args).some((field) => !allowed.has(field))) throw new Error('键位配置包含未知字段');
  if (
    args.name !== undefined &&
    (typeof args.name !== 'string' || !args.name.trim() || args.name.length > 80)
  )
    throw new Error('name 必须是1..80字的方案名');
  if (args.replace !== undefined && typeof args.replace !== 'boolean')
    throw new Error('replace 必须是布尔值');
  if (args.enabled !== undefined && typeof args.enabled !== 'boolean')
    throw new Error('enabled 必须是布尔值');
  if (args.buttons !== undefined && (!Array.isArray(args.buttons) || args.buttons.length > 50))
    throw new Error('buttons 必须是最多50项的数组');
  if (args.removeKeys !== undefined && (!Array.isArray(args.removeKeys) || args.removeKeys.length > 50))
    throw new Error('removeKeys 必须是最多50项的数组');
  const bindings: KeyBinding[] = ((args.buttons as unknown[] | undefined) ?? []).map((value) => {
    const b = object(value, 'button');
    if (Object.keys(b).some((field) => !['key', 'label', 'x', 'y'].includes(field)))
      throw new Error('button 包含未知字段');
    if (typeof b.label !== 'string' || !b.label.trim() || b.label.length > 24)
      throw new Error('label 必须是1..24字的动作名称');
    return {
      key: key(b.key),
      label: b.label.trim(),
      x: coordinate(b.x, 'x'),
      y: coordinate(b.y, 'y'),
    };
  });
  const normalized = bindings.map((b) => b.key);
  if (new Set(normalized).size !== normalized.length) throw new Error('buttons 存在重复按键');
  const removed = ((args.removeKeys as unknown[] | undefined) ?? []).map(key);
  if (removed.some((k) => normalized.includes(k))) throw new Error('同一按键不能同时添加和删除');
  const store = useGameProfileStore.getState();
  const name = typeof args.name === 'string' ? args.name.trim() : undefined;
  const existing = name ? store.profiles.find((p) => p.name === name) : store.active();
  let joystick = existing?.joystick ?? { centerX: 0.18, centerY: 0.8, radius: 0.1 };
  if (args.joystick !== undefined) {
    const j = object(args.joystick, 'joystick');
    if (Object.keys(j).some((field) => !['centerX', 'centerY', 'radius', 'enabled'].includes(field)))
      throw new Error('joystick 包含未知字段');
    if (j.enabled !== undefined && typeof j.enabled !== 'boolean')
      throw new Error('joystick.enabled 必须是布尔值');
    joystick = {
      ...joystick,
      ...(j.enabled !== undefined ? { enabled: j.enabled } : {}),
      centerX: coordinate(j.centerX, 'centerX'),
      centerY: coordinate(j.centerY, 'centerY'),
      radius: coordinate(j.radius, 'radius', 0.02, 0.4),
    };
  }
  if (Object.keys(args).length === 0) throw new Error('请提供需要修改的键位、摇杆或方案');
  const buttons = (args.replace ? [] : (existing?.buttons ?? [])).filter((b) => {
    const oldKey = normalizeMappingKey(b.key);
    return oldKey === null || (!removed.includes(oldKey) && !normalized.includes(oldKey));
  });
  buttons.push(...bindings);
  if (buttons.length > 50) throw new Error('方案最多保存50个动作按键');
  // All validation is complete; preserve package/note/other bindings on updates.
  if (existing) {
    store.update(existing.id, { buttons, joystick });
    store.setActive(existing.id);
  } else store.add({ name: name ?? '默认游戏', packageName: '', note: '', buttons, joystick });
  if (args.enabled !== undefined) useKeyboardMapStore.getState().setEnabled(args.enabled);
  return JSON.stringify({
    profile: useGameProfileStore.getState().active(),
    enabled: useKeyboardMapStore.getState().enabled,
  });
}
