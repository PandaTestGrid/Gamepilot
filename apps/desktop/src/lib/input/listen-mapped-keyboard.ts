import type { GameProfile } from '@/stores/gameProfile.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';
import { useSessionStore } from '@/stores/session.store';
import { useActionModelStore } from '@/stores/actionModel.store';
import { DEFAULT_CAMERA_KEYS, DEFAULT_JOYSTICK_KEYS, normalizeDirectionKey, normalizeMappingKey } from './keyboard-mapping-keys';
import { createMappedActions } from './mapped-actions';
const claimed = new WeakSet<KeyboardEvent>();

export function listenMappedKeyboard(deviceId: string, profile: GameProfile): () => void {
  const actions = createMappedActions(deviceId, profile);
  const movement = profile.joystick.enabled !== false ? { ...DEFAULT_JOYSTICK_KEYS, ...profile.joystick.keys } : null;
  const camera = profile.camera ? { ...DEFAULT_CAMERA_KEYS, ...profile.camera.keys } : null;
  const aliases: string[] = movement && !camera ? [DEFAULT_CAMERA_KEYS.up, DEFAULT_CAMERA_KEYS.left, DEFAULT_CAMERA_KEYS.down, DEFAULT_CAMERA_KEYS.right] : [];
  const keys = new Set([...aliases, ...(movement ? Object.values(movement) : []), ...(camera ? Object.values(camera) : []), ...(profile.buttons ?? []).map(b => b.key)].map(k => normalizeDirectionKey(k) ?? normalizeMappingKey(k) ?? k.toLowerCase()));
  const held = new Map<string,string>();
  let disposed = false;
  const report = (e: unknown) => { useSessionStore.setState({ error: `键盘映射执行失败：${String(e)}` }); };
  const publish = () => {
    const pressed = new Set(held.values());
    const directions = new Set([...(movement ? Object.values(movement) : []), ...(camera ? Object.values(camera) : []), ...aliases].map(k => normalizeDirectionKey(k) ?? k.toLowerCase()));
    useKeyboardMapStore.getState().setPressedKeys([...pressed].filter(key => !directions.has(key)));
    const has = (key: string) => pressed.has(normalizeDirectionKey(key) ?? key.toLowerCase());
    const dx = movement ? Number(has(movement.right) || (!camera && pressed.has('arrowright'))) - Number(has(movement.left) || (!camera && pressed.has('arrowleft'))) : 0;
    const dy = movement ? Number(has(movement.down) || (!camera && pressed.has('arrowdown'))) - Number(has(movement.up) || (!camera && pressed.has('arrowup'))) : 0;
    const length = Math.hypot(dx,dy) || 1;
    useKeyboardMapStore.getState().setVector({ dx: dx / length, dy: dy / length });
  };
  const release = () => { if (!held.size) return; held.clear(); publish(); void actions.release().catch(report); };
  const keyDown = (e: KeyboardEvent) => {
    if (disposed || claimed.has(e) || e.repeat || e.isComposing || e.metaKey || useActionModelStore.getState().running) return;
    if (e.target instanceof HTMLElement && e.target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])')) return;
    const key = normalizeDirectionKey(e.key) ?? normalizeMappingKey(e.key);
    if (!key || !keys.has(key) || (e.ctrlKey && key !== 'control') || (e.altKey && key !== 'alt')) return;
    const id = e.code || key;
    if (held.has(id)) return;
    e.preventDefault(); claimed.add(e); held.set(id,key); publish();
    void actions.down(key).then(result => {
      if (result?.accepted === false) {
        if (held.get(id) === key) held.delete(id);
        publish();
        useSessionStore.setState({ error: result.message });
      }
    }).catch(error => { held.clear(); publish(); report(error); });
  };
  const keyUp = (e: KeyboardEvent) => {
    const id = e.code || normalizeDirectionKey(e.key) || normalizeMappingKey(e.key);
    const key = id ? held.get(id) : undefined;
    if (!key || !id) return;
    e.preventDefault(); held.delete(id); publish(); void actions.up(key).catch(report);
  };
  const visibility = () => { if (document.hidden) release(); };
  const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') release(); };
  const timer = window.setInterval(() => { void actions.heartbeat().catch(error => { held.clear(); publish(); report(error); }); }, 200);
  window.addEventListener('keydown',keyDown); window.addEventListener('keydown',escape);
  window.addEventListener('keyup',keyUp); window.addEventListener('blur',release); document.addEventListener('visibilitychange',visibility);
  return () => { disposed = true; window.clearInterval(timer); window.removeEventListener('keydown',keyDown); window.removeEventListener('keydown',escape); window.removeEventListener('keyup',keyUp); window.removeEventListener('blur',release); document.removeEventListener('visibilitychange',visibility); if (held.size) { held.clear(); publish(); } void actions.dispose().catch(report); };
}
