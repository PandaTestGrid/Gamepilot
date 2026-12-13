/**
 * 键盘映射轮盘：把 W/A/S/D（可组合）映射成设备屏幕上的虚拟摇杆。
 *
 * - 按住 W = 一直向前；同时按 D = 斜着走（八方向）；
 * - 走的是真实 touch down/move/up，游戏看到的是摇杆被推住；
 * - 只在「键盘映射」开启且焦点不在输入框时生效。
 *
 * 另有面板设置（参考模拟器键位面板）：显示按键提示、覆盖层透明度。
 */
import { create } from 'zustand';

const STORAGE_KEY = 'gamepilot.keyboard-map.v1';
const OPACITY_KEY = 'gamepilot.keyboard-map.opacity';
const HINTS_KEY = 'gamepilot.keyboard-map.hints';

export interface JoystickVector {
  readonly dx: number;
  readonly dy: number;
}

export interface AiMappingFeedback {
  readonly owner: string;
  readonly deviceId: string;
  readonly profileId: string;
  readonly keys: readonly string[];
  readonly vector: JoystickVector;
}

interface KeyboardMapState {
  readonly aiFeedback: AiMappingFeedback | null;
  readonly setAiFeedback: (feedback: AiMappingFeedback) => void;
  readonly clearAiFeedback: (owner: string) => void;
  readonly enabled: boolean;
  /** 映射编辑模式：可拖动摇杆/按键、按键捕获、删除 */
  readonly editing: boolean;
  readonly center: { readonly x: number; readonly y: number };
  readonly radius: number;
  readonly vector: JoystickVector;
  /** Accepted action keys held physically; joystick directions use vector instead. */
  readonly pressedKeys: readonly string[];
  /** 镜头累计偏航（弧度，近似值）；采集轨迹时用来把「前」转回世界方向。 */
  readonly cameraYaw: number;
  /** 非编辑时是否在画面上显示键位标记（参考模拟器「显示按键提示」） */
  readonly showHints: boolean;
  /** 非编辑时覆盖层透明度 0.2~1（参考模拟器「透明度」） */
  readonly opacity: number;
  readonly setPressedKeys: (keys: readonly string[]) => void;
  readonly turnCamera: (delta: number) => void;
  readonly setEnabled: (enabled: boolean) => void;
  readonly setEditing: (editing: boolean) => void;
  readonly setJoystick: (center: { readonly x: number; readonly y: number }, radius: number) => void;
  readonly setVector: (vector: JoystickVector) => void;
  readonly setShowHints: (showHints: boolean) => void;
  readonly setOpacity: (opacity: number) => void;
}

function loadEnabled(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function loadNumber(key: string, fallback: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    const value = Number(raw);
    return Number.isFinite(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

function loadBool(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? fallback : raw === '1';
  } catch {
    return fallback;
  }
}

function store(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore
  }
}

export const useKeyboardMapStore = create<KeyboardMapState>()((set) => ({
  aiFeedback: null,
  setAiFeedback: (feedback) => set({ aiFeedback: feedback }),
  clearAiFeedback: (owner) => set((state) => (state.aiFeedback?.owner === owner ? { aiFeedback: null } : {})),
  enabled: loadEnabled(),
  editing: false,
  center: { x: 0.18, y: 0.8 },
  radius: 0.1,
  vector: { dx: 0, dy: 0 },
  pressedKeys: [],
  cameraYaw: 0,
  showHints: loadBool(HINTS_KEY, true),
  opacity: loadNumber(OPACITY_KEY, 0.8),
  setPressedKeys: (keys) => set({ pressedKeys: [...keys] }),
  turnCamera: (delta) => set((state) => ({ cameraYaw: state.cameraYaw + delta })),
  setEditing: (editing) =>
    set((state) => ({ editing: state.enabled && editing, vector: { dx: 0, dy: 0 }, pressedKeys: [] })),

  setJoystick: (center, radius) => set({ center, radius: Math.min(0.4, Math.max(0.02, radius)) }),

  setEnabled: (enabled) => {
    store(STORAGE_KEY, enabled ? '1' : '0');
    set((state) => ({
      enabled,
      editing: enabled && state.editing,
      vector: { dx: 0, dy: 0 },
      pressedKeys: [],
      cameraYaw: 0,
    }));
  },
  setVector: (vector) => set({ vector }),
  setShowHints: (showHints) => {
    store(HINTS_KEY, showHints ? '1' : '0');
    set({ showHints });
  },
  setOpacity: (opacity) => {
    const clamped = Math.min(1, Math.max(0.2, opacity));
    store(OPACITY_KEY, String(clamped));
    set({ opacity: clamped });
  },
}));
