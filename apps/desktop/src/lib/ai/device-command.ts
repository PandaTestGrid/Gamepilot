/** Convert a parsed screen operation to the capability of the selected device, never the host. */
import { ANDROID_KEYS, IOS_KEYS, type DevicePlatform } from './live-device-tools';

export function deviceCommand(platform: DevicePlatform, name: string, json: string) {
  const args = JSON.parse(json) as Record<string, unknown>;
  if (name === 'open_app' && platform === 'android') return { name: 'android_launch_app', json };
  if (name === 'press_key') {
    const key = String(args.key);
    if (platform === 'android' && ANDROID_KEYS.some((item) => item === key)) return { name: 'android_key', json };
    if (platform === 'ios' && IOS_KEYS.some((item) => item === key)) return { name: 'ios_key', json };
  }
  if (name === 'tap_screen' && args.button === 'middle') throw new Error('当前设备不支持中键');
  if (name === 'scroll_screen') {
    const dx = Number(args.deltaX), dy = Number(args.deltaY);
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) throw new Error('滚动参数无效');
    if (platform === 'android' || platform === 'ios') {
      const x = Number(args.x), y = Number(args.y);
      const clamp = (v: number) => Math.max(0.02, Math.min(0.98, v));
      const scale = 0.5 / Math.max(500, Math.abs(dx), Math.abs(dy));
      return { name: 'swipe_screen', json: JSON.stringify({ fromX: clamp(x + dx * scale / 2), fromY: clamp(y + dy * scale / 2),
        toX: clamp(x - dx * scale / 2), toY: clamp(y - dy * scale / 2), durationMs: 260 }) };
    }
    if (dx || !dy) throw new Error('当前窗口仅支持纵向滚动');
    return { name: 'mouse_scroll', json: JSON.stringify({ direction: dy > 0 ? 'down' : 'up', amount: Math.min(10, Math.ceil(Math.abs(dy) / 100)) }) };
  }
  if (['open_app', 'open_url', 'pointer_down', 'pointer_up', 'move_pointer'].includes(name)) {
    throw new Error(`当前设备不支持 ${name}，请改用画面上的控件`);
  }
  return { name, json };
}
