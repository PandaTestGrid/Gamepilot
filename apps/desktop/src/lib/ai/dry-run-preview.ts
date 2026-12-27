/** AI 演练（dry-run）：把设备操作工具转成画面预览，不真正执行。 */
import {
  IOS_KEY_LABELS,
  MACOS_SHORTCUTS,
  SWIPE_PATHS,
  WINDOWS_SHORTCUTS,
  type IosKey,
  type MacosShortcutAction,
  type SwipeDirection,
  type WindowsShortcutAction,
} from './live-device-tools';
import { isPluginPanelTool } from './plugin-interaction';

export interface DryRunPreview {
  readonly label: string;
  readonly detail: string;
  readonly content: string;
  readonly marker: {
    readonly x?: number;
    readonly y?: number;
    readonly x2?: number;
    readonly y2?: number;
  };
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseArgs(argsJson: string): Record<string, unknown> {
  try {
    const value = JSON.parse(argsJson || '{}') as unknown;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function previewToolCall(name: string, argsJson: string): DryRunPreview | null {
  const args = parseArgs(argsJson);
  if (isPluginPanelTool(name)) {
    const label = name === 'open_plugin' ? '打开插件' : '测试插件按钮';
    const detail = [args.extension, args.button].filter((value) => typeof value === 'string').join(' · ');
    return { label, detail, content: `演练：${label}${detail ? `「${detail}」` : ''}，未执行`, marker: {} };
  }
  if (name === 'create_plugin') {
    const label = typeof args.name === 'string' && args.name.trim()
      ? args.name.trim()
      : typeof args.id === 'string' && args.id.trim()
        ? args.id.trim()
        : '未命名插件';
    return {
      label: '创建插件',
      detail: label,
      content: `演练：创建并安装插件「${label}」，未安装`,
      marker: {},
    };
  }
  if (name === 'run_plugin') {
    const extension = typeof args.extension === 'string' ? args.extension : '';
    const command = typeof args.command === 'string' ? args.command : '';
    return {
      label: '运行插件',
      detail: `${extension}:${command}`,
      content: `演练：运行插件 ${extension}:${command}，未执行`,
      marker: {},
    };
  }
  if (name === 'tap_screen' || name === 'tap_and_verify') {
    const x = asNumber(args.x);
    const y = asNumber(args.y);
    const coords = x !== null && y !== null ? ` (${x.toFixed(2)}, ${y.toFixed(2)})` : '';
    return {
      label: '点击',
      detail: `点击${coords}`,
      content: `演练：点击${coords}，未执行`,
      marker: {
        ...(x !== null ? { x } : {}),
        ...(y !== null ? { y } : {}),
      },
    };
  }
  if (name === 'swipe_screen') {
    const x1 = asNumber(args.x1);
    const y1 = asNumber(args.y1);
    const x2 = asNumber(args.x2);
    const y2 = asNumber(args.y2);
    const complete = x1 !== null && y1 !== null && x2 !== null && y2 !== null;
    const coords = complete ? ` (${x1.toFixed(2)}, ${y1.toFixed(2)}) → (${x2.toFixed(2)}, ${y2.toFixed(2)})` : '';
    return {
      label: '滑动',
      detail: '滑动',
      content: `演练：滑动${coords}，未执行`,
      marker: {
        ...(x1 !== null ? { x: x1 } : {}),
        ...(y1 !== null ? { y: y1 } : {}),
        ...(x2 !== null ? { x2 } : {}),
        ...(y2 !== null ? { y2 } : {}),
      },
    };
  }
  if (name === 'touch_screen') {
    const phase = typeof args.phase === 'string' ? args.phase : 'touch';
    const x = asNumber(args.x);
    const y = asNumber(args.y);
    return {
      label: `触控 ${phase}`,
      detail: `触控 ${phase}`,
      content: '演练：触控操作，未执行',
      marker: {
        ...(x !== null ? { x } : {}),
        ...(y !== null ? { y } : {}),
      },
    };
  }
  if (name === 'press_key') {
    const key = typeof args.key === 'string' ? args.key : typeof args.name === 'string' ? args.name : '按键';
    return {
      label: `按键 ${key}`,
      detail: `按键 ${key}`,
      content: `演练：按键 ${key}，未执行`,
      marker: {},
    };
  }
  if (name === 'type_text') {
    const text = typeof args.text === 'string' ? args.text : '';
    const preview = text.length > 24 ? `${text.slice(0, 24)}…` : text;
    return {
      label: '输入文字',
      detail: preview,
      content: `演练：输入文字「${preview}」，未执行`,
      marker: {},
    };
  }
  if (name === 'keyboard_control') {
    const events = Array.isArray(args.events) ? args.events.length : 0;
    return {
      label: '键盘操作',
      detail: `${events} 个事件`,
      content: `演练：键盘操作 ${events} 个事件，未执行`,
      marker: {},
    };
  }
  if (name === 'joystick_move') {
    const direction = typeof args.direction === 'string' ? args.direction : '';
    return {
      label: direction ? `摇杆 ${direction}` : '摇杆',
      detail: direction,
      content: `演练：摇杆${direction ? ` ${direction}` : ''}，未执行`,
      marker: {},
    };
  }
  if (name === 'move_start' || name === 'move_update' || name === 'move_stop' || name === 'move_for' || name === 'turn_camera') {
    const label = name === 'turn_camera' ? '转动视角' : '角色移动';
    return { label, detail: name, content: `演练：${label}，未执行`, marker: {} };
  }
  if (name === 'android_key') {
    const key = typeof args.key === 'string' ? args.key : '按键';
    return { label: `Android ${key}`, detail: key, content: `演练：Android ${key}，未执行`, marker: {} };
  }
  if (name === 'android_launch_app') {
    const app = typeof args.app === 'string' ? args.app : '';
    return {
      label: '启动应用',
      detail: app || '应用',
      content: `演练：启动应用「${app}」，未执行`,
      marker: {},
    };
  }
  if (name === 'swipe_direction') {
    const direction = typeof args.direction === 'string' ? args.direction.toLowerCase() : '';
    const path = direction in SWIPE_PATHS ? SWIPE_PATHS[direction as SwipeDirection] : null;
    if (!path) {
      return { label: '滑动', detail: direction, content: '演练：滑动，未执行', marker: {} };
    }
    return {
      label: `向${path.label}滑动`,
      detail: `${direction} · 滑动`,
      content: `演练：向${path.label}滑动，未执行`,
      marker: { x: path.x1, y: path.y1, x2: path.x2, y2: path.y2 },
    };
  }
  if (name === 'windows_shortcut') {
    const action = typeof args.action === 'string' ? args.action.toLowerCase().replace(/[\s-]+/g, '_') : '';
    const shortcut = Object.prototype.hasOwnProperty.call(WINDOWS_SHORTCUTS, action)
      ? WINDOWS_SHORTCUTS[action as WindowsShortcutAction]
      : null;
    const label = shortcut?.label ?? action;
    return {
      label: `Windows ${label || '快捷键'}`,
      detail: shortcut?.keys ?? '',
      content: `演练：Windows ${label || '快捷键'}，未执行`,
      marker: {},
    };
  }
  if (name === 'ios_key') {
    const key = typeof args.key === 'string' ? args.key.toLowerCase() : '';
    const label = key in IOS_KEY_LABELS ? IOS_KEY_LABELS[key as IosKey] : key || '按键';
    return { label: `iOS ${label}`, detail: key, content: `演练：iOS ${label}，未执行`, marker: {} };
  }
  if (name === 'macos_shortcut') {
    const action = typeof args.action === 'string' ? args.action.toLowerCase().replace(/[\s-]+/g, '_') : '';
    const shortcut = Object.prototype.hasOwnProperty.call(MACOS_SHORTCUTS, action)
      ? MACOS_SHORTCUTS[action as MacosShortcutAction]
      : null;
    const label = shortcut?.label ?? action;
    return {
      label: `macOS ${label || '快捷键'}`,
      detail: shortcut?.keys ?? '',
      content: `演练：macOS ${label || '快捷键'}，未执行`,
      marker: {},
    };
  }
  if (name === 'mouse_scroll') {
    const direction = typeof args.direction === 'string' ? args.direction.toLowerCase() : '';
    const amount = asNumber(args.amount) ?? 3;
    const label = direction === 'down' ? '滚轮向下' : '滚轮向上';
    return { label, detail: `${amount} 格`, content: `演练：${label} ${amount} 格，未执行`, marker: {} };
  }
  return null;
}
