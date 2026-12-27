/** Ordinary device actions exposed directly to the realtime duplex model. */
import type { DeviceApp } from '@/lib/rpc/device-apps';

export const ANDROID_KEYS = [
  'back',
  'home',
  'recents',
  'menu',
  'volume_up',
  'volume_down',
  'volume_mute',
  'power',
] as const;

export type AndroidKey = (typeof ANDROID_KEYS)[number];

export const ANDROID_KEY_LABELS: Readonly<Record<AndroidKey, string>> = {
  back: '返回',
  home: '主页',
  recents: '最近任务',
  menu: '菜单',
  volume_up: '音量加',
  volume_down: '音量减',
  volume_mute: '静音',
  power: '电源键',
};

export const WINDOWS_SHORTCUTS = {
  show_desktop: { keys: 'win+d', label: '显示桌面' },
  task_view: { keys: 'win+tab', label: '任务视图' },
  switch_window: { keys: 'alt+tab', label: '切换窗口' },
  close_window: { keys: 'alt+f4', label: '关闭窗口' },
  open_explorer: { keys: 'win+e', label: '打开文件资源管理器' },
  open_run: { keys: 'win+r', label: '打开运行' },
  open_settings: { keys: 'win+i', label: '打开设置' },
  lock_screen: { keys: 'win+l', label: '锁屏' },
  search: { keys: 'win+s', label: '打开搜索' },
  quick_settings: { keys: 'win+a', label: '打开快速设置' },
  clipboard: { keys: 'win+v', label: '打开剪贴板' },
  task_manager: { keys: 'ctrl+shift+esc', label: '打开任务管理器' },
  screenshot: { keys: 'win+shift+s', label: '截图' },
  copy: { keys: 'ctrl+c', label: '复制' },
  paste: { keys: 'ctrl+v', label: '粘贴' },
  cut: { keys: 'ctrl+x', label: '剪切' },
  undo: { keys: 'ctrl+z', label: '撤销' },
  select_all: { keys: 'ctrl+a', label: '全选' },
  save: { keys: 'ctrl+s', label: '保存' },
} as const;

export type WindowsShortcutAction = keyof typeof WINDOWS_SHORTCUTS;

export const IOS_KEYS = ['home', 'lock', 'volume_up', 'volume_down', 'mute', 'siri'] as const;

export type IosKey = (typeof IOS_KEYS)[number];

export const IOS_KEY_LABELS: Readonly<Record<IosKey, string>> = {
  home: '主屏幕',
  lock: '锁屏',
  volume_up: '音量加',
  volume_down: '音量减',
  mute: '静音',
  siri: 'Siri',
};

export const MACOS_SHORTCUTS = {
  spotlight: { keys: 'cmd+space', label: '聚焦搜索' },
  switch_app: { keys: 'cmd+tab', label: '切换应用' },
  close_window: { keys: 'cmd+w', label: '关闭窗口' },
  quit_app: { keys: 'cmd+q', label: '退出应用' },
  minimize: { keys: 'cmd+m', label: '最小化' },
  hide_app: { keys: 'cmd+h', label: '隐藏应用' },
  new_window: { keys: 'cmd+n', label: '新建窗口' },
  save: { keys: 'cmd+s', label: '保存' },
  find: { keys: 'cmd+f', label: '查找' },
  copy: { keys: 'cmd+c', label: '复制' },
  paste: { keys: 'cmd+v', label: '粘贴' },
  cut: { keys: 'cmd+x', label: '剪切' },
  undo: { keys: 'cmd+z', label: '撤销' },
  redo: { keys: 'cmd+shift+z', label: '重做' },
  select_all: { keys: 'cmd+a', label: '全选' },
  lock_screen: { keys: 'ctrl+cmd+q', label: '锁屏' },
  screenshot: { keys: 'cmd+shift+3', label: '全屏截图' },
  screenshot_area: { keys: 'cmd+shift+4', label: '区域截图' },
  screenshot_options: { keys: 'cmd+shift+5', label: '截图选项' },
  mission_control: { keys: 'ctrl+up', label: '调度中心' },
  app_windows: { keys: 'ctrl+down', label: '应用窗口' },
} as const;

export type MacosShortcutAction = keyof typeof MACOS_SHORTCUTS;

export type DevicePlatform = 'android' | 'ios' | 'windows' | 'macos' | 'other';

/** macOS local windows also use kind='windows'; distinguish them by their stable id/URI. */
export function devicePlatform(
  device: { readonly id: string; readonly uri: string; readonly kind: string } | null | undefined,
): DevicePlatform {
  if (!device) return 'other';
  if (device.id.startsWith('macos:') || device.uri.startsWith('Mac://')) return 'macos';
  if (device.id.startsWith('windows:') || device.uri.startsWith('Windows://')) return 'windows';
  if (device.kind === 'android' || device.kind === 'emulator') return 'android';
  if (device.kind === 'ios') return 'ios';
  return 'other';
}

export type SwipeDirection = 'up' | 'down' | 'left' | 'right';

export const SWIPE_PATHS: Readonly<
  Record<SwipeDirection, { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly label: string }>
> = {
  up: { x1: 0.5, y1: 0.78, x2: 0.5, y2: 0.22, label: '向上' },
  down: { x1: 0.5, y1: 0.22, x2: 0.5, y2: 0.78, label: '向下' },
  left: { x1: 0.82, y1: 0.5, x2: 0.18, y2: 0.5, label: '向左' },
  right: { x1: 0.18, y1: 0.5, x2: 0.82, y2: 0.5, label: '向右' },
};

export const LIVE_DEVICE_TOOL_NAMES: ReadonlySet<string> = new Set([
  'android_key',
  'android_launch_app',
  'ios_key',
  'swipe_direction',
  'windows_shortcut',
  'macos_shortcut',
  'mouse_scroll',
]);

export function isLiveDeviceToolName(name: string | undefined): boolean {
  return Boolean(name && LIVE_DEVICE_TOOL_NAMES.has(name));
}

function parseObject(name: string, json: string): Record<string, unknown> {
  try {
    const value = JSON.parse(json || '{}') as unknown;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    // Fall through to the uniform parameter error below.
  }
  throw new Error(`${name} 参数必须是有效 JSON 对象`);
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function parseAndroidKeyArgs(json: string): AndroidKey {
  const args = parseObject('android_key', json);
  const key = asText(args.key).toLowerCase();
  if (!(ANDROID_KEYS as readonly string[]).includes(key)) {
    throw new Error(`android_key 仅支持：${ANDROID_KEYS.join('/')}`);
  }
  return key as AndroidKey;
}

export function parseLaunchAppArgs(json: string): string {
  const args = parseObject('android_launch_app', json);
  const app = asText(args.app);
  if (!app) throw new Error('android_launch_app 需要 app（应用名称或包名）');
  if (app.length > 200) throw new Error('应用名称过长');
  return app;
}

export interface SwipeDirectionArgs {
  readonly direction: SwipeDirection;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly durationMs: number;
  readonly label: string;
}

export function parseSwipeDirectionArgs(json: string): SwipeDirectionArgs {
  const args = parseObject('swipe_direction', json);
  const direction = asText(args.direction).toLowerCase();
  if (!(direction in SWIPE_PATHS)) {
    throw new Error('swipe_direction 仅支持 up/down/left/right');
  }
  let durationMs = 260;
  if (args.durationMs !== undefined) {
    const raw = typeof args.durationMs === 'number' ? args.durationMs : Number(args.durationMs);
    if (!Number.isFinite(raw)) throw new Error('swipe_direction 的 durationMs 必须是数字');
    durationMs = Math.max(80, Math.min(2000, Math.round(raw)));
  }
  const path = SWIPE_PATHS[direction as SwipeDirection];
  return {
    direction: direction as SwipeDirection,
    x1: path.x1,
    y1: path.y1,
    x2: path.x2,
    y2: path.y2,
    durationMs,
    label: path.label,
  };
}

export interface WindowsShortcutArgs {
  readonly action: WindowsShortcutAction;
  readonly keys: string;
  readonly label: string;
}

export function parseWindowsShortcutArgs(json: string): WindowsShortcutArgs {
  const args = parseObject('windows_shortcut', json);
  const action = asText(args.action).toLowerCase().replace(/[\s-]+/g, '_');
  if (!Object.prototype.hasOwnProperty.call(WINDOWS_SHORTCUTS, action)) {
    throw new Error(`windows_shortcut 不支持该 action；可用：${Object.keys(WINDOWS_SHORTCUTS).join('/')}`);
  }
  const shortcut = WINDOWS_SHORTCUTS[action as WindowsShortcutAction];
  return { action: action as WindowsShortcutAction, keys: shortcut.keys, label: shortcut.label };
}

export function parseIosKeyArgs(json: string): IosKey {
  const args = parseObject('ios_key', json);
  const key = asText(args.key).toLowerCase();
  if (!(IOS_KEYS as readonly string[]).includes(key)) {
    throw new Error(`ios_key 仅支持：${IOS_KEYS.join('/')}`);
  }
  return key as IosKey;
}

export interface MacosShortcutArgs {
  readonly action: MacosShortcutAction;
  readonly keys: string;
  readonly label: string;
}

export function parseMacosShortcutArgs(json: string): MacosShortcutArgs {
  const args = parseObject('macos_shortcut', json);
  const action = asText(args.action).toLowerCase().replace(/[\s-]+/g, '_');
  if (!Object.prototype.hasOwnProperty.call(MACOS_SHORTCUTS, action)) {
    throw new Error(`macos_shortcut 不支持该 action；可用：${Object.keys(MACOS_SHORTCUTS).join('/')}`);
  }
  const shortcut = MACOS_SHORTCUTS[action as MacosShortcutAction];
  return { action: action as MacosShortcutAction, keys: shortcut.keys, label: shortcut.label };
}

export interface MouseScrollArgs {
  readonly direction: 'up' | 'down';
  readonly amount: number;
  readonly x: number;
  readonly y: number;
  readonly deltaX: number;
  readonly deltaY: number;
}

export function parseMouseScrollArgs(json: string): MouseScrollArgs {
  const args = parseObject('mouse_scroll', json);
  const direction = asText(args.direction).toLowerCase();
  if (direction !== 'up' && direction !== 'down') {
    throw new Error('mouse_scroll 的 direction 只能是 up 或 down');
  }
  let amount = 3;
  if (args.amount !== undefined) {
    const raw = typeof args.amount === 'number' ? args.amount : Number(args.amount);
    if (!Number.isFinite(raw)) throw new Error('mouse_scroll 的 amount 必须是数字');
    amount = Math.max(1, Math.min(10, Math.round(raw)));
  }
  return {
    direction,
    amount,
    x: 0.5,
    y: 0.5,
    deltaX: 0,
    deltaY: direction === 'up' ? amount : -amount,
  };
}

export type AndroidAppMatch =
  | { readonly kind: 'found'; readonly app: DeviceApp }
  | { readonly kind: 'missing' }
  | { readonly kind: 'ambiguous'; readonly apps: readonly DeviceApp[] };

/** Resolve an app name or package against the installed Android app list. */
export function matchAndroidApp(apps: readonly DeviceApp[], query: string): AndroidAppMatch {
  const needle = query.trim().toLowerCase();
  if (!needle) return { kind: 'missing' };
  const exact = apps.filter(
    (app) => app.packageName.toLowerCase() === needle || (app.name ?? '').trim().toLowerCase() === needle,
  );
  if (exact.length === 1 && exact[0]) return { kind: 'found', app: exact[0] };
  if (exact.length > 1) return { kind: 'ambiguous', apps: exact };
  const partial = apps.filter(
    (app) => app.packageName.toLowerCase().includes(needle) || (app.name ?? '').trim().toLowerCase().includes(needle),
  );
  if (partial.length === 1 && partial[0]) return { kind: 'found', app: partial[0] };
  if (partial.length > 1) return { kind: 'ambiguous', apps: partial };
  return { kind: 'missing' };
}
