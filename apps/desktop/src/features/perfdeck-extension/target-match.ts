import type { PerfDevice } from './types';

const PREFIX = /^(android|ios|emulator|windows|macos):/i;
const compact = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '');

/** adb 序列号是 `ip:port`（非本机模拟器）就是无线连接。 */
export function isWirelessSerial(screenId: string): boolean {
  const serial = screenId.replace(PREFIX, '');
  return /^android:/i.test(screenId) && /:\d+$/.test(serial) && !serial.startsWith('127.0.0.1:');
}

/**
 * 画面设备 id（`android:10.0.0.2:5555` / `ios:0000-ABC`）→ 性能组件里的那台设备。
 * 组件对无线 Android 用硬件序列号当 id，所以依次试：
 *   1. id 直接相等（去掉平台前缀、iOS 忽略连字符与大小写）；
 *   2. 组件上报的 adb 序列号别名；
 *   3. 同一平台里机型名唯一匹配（旧组件没有别名时兜底，`SM S9180` ≈ `SM-S9180`）。
 */
export function matchPerfDevice(devices: readonly PerfDevice[], screenId: string, screenName = ''): PerfDevice | null {
  const serial = screenId.replace(PREFIX, '');
  if (!serial) return null;
  const same = (value: string): boolean => value === serial || compact(value) === compact(serial);
  // 同一台手机 USB 和无线会各出一条：按画面当前的连接方式选对应那条（功耗类指标只有无线才有）。
  const matches = devices.filter((item) => same(item.id) || (item.aliases ?? []).some(same));
  const direct = matches.find((item) => item.wifi === isWirelessSerial(screenId)) ?? matches[0];
  if (direct) return direct;
  const platform = /^ios:/i.test(screenId) ? 'ios' : /^(android|emulator):/i.test(screenId) ? 'android' : '';
  const name = compact(screenName);
  if (!platform || !name) return null;
  const candidates = devices.filter(
    (item) => item.platform === platform && [item.name, item.model].some((value) => value && compact(value) === name),
  );
  return candidates.length === 1 ? (candidates[0] ?? null) : null;
}
