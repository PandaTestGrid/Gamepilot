/**
 * 游戏档案（Game Profile）：每款游戏一套控制配置。
 *
 * 保存摇杆中心/半径、包名、备注；启用后键盘映射轮盘与 AI 的 joystick_move
 * 都用这套坐标（不同游戏摇杆位置不一样，避免每次都手调）。
 */
import { create } from 'zustand';

import type { DirectionKeys } from '@/lib/input/keyboard-mapping-keys';

import { useKeyboardMapStore } from '@/stores/keyboardMap.store';

const STORAGE_KEY = 'gamepilot.game-profiles.v1';

/**
 * 一个动作按键 = 游戏画面上的一个触点。
 *
 * 没有「点击 / 长按」之分：按住键盘就是按住屏幕，松开键盘就是抬起手指。
 * 短按自然就是点一下，按住多久就按多久，由用户自己决定何时松开。
 */
export interface KeyBinding {
  readonly key: string;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  /**
   * 模型键位 token（如 LB/RB/MB/Space）：模型训练用的是键鼠 token，
   * 执行前用这里翻译成上面的实际按键；不填则用按键名本身。
   */
  readonly modelKey?: string;
}

export interface GameProfile {
  readonly id: string;
  readonly name: string;
  readonly packageName: string;
  readonly note: string;
  readonly joystick: {
    /** Only false removes the direction control; omitted remains enabled for legacy profiles. */
    readonly enabled?: boolean;
    readonly centerX: number;
    readonly centerY: number;
    readonly radius: number;
    /** 四方向键位（默认 W/A/S/D，可改） */
    readonly keys?: DirectionKeys;
  };
  /**
   * 镜头拖动原点（可选）：模型输出鼠标 X/Y 时从这里起拖，位移量 = 鼠标/1000×屏幕。
   * 不配 = 不转镜头（触屏游戏有些没有镜头控制）。`label` 是显示名（默认「镜头」）。
   */
  readonly camera?: {
    readonly centerX: number;
    readonly centerY: number;
    readonly label?: string;
    /** 拖动速度百分比（10–200，默认 100），不改变最大滑动距离。 */
    readonly sensitivity?: number;
    /** 四方向键位（默认方向键，可改） */
    readonly keys?: DirectionKeys;
  };
  readonly buttons?: readonly KeyBinding[];
}

interface GameProfileState {
  readonly profiles: readonly GameProfile[];
  readonly activeId: string | null;
  readonly add: (profile: Omit<GameProfile, 'id'>) => string;
  readonly update: (id: string, patch: Partial<Omit<GameProfile, 'id'>>) => void;
  readonly remove: (id: string) => void;
  readonly setActive: (id: string | null) => void;
  readonly active: () => GameProfile | null;
}

interface Persisted {
  readonly profiles: readonly GameProfile[];
  readonly activeId: string | null;
}

function load(): Persisted {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { profiles: [], activeId: null };
    }
    const parsed = JSON.parse(raw) as Partial<Persisted>;
    if (!Array.isArray(parsed.profiles)) {
      return { profiles: [], activeId: null };
    }
    const profiles = parsed.profiles.filter(
      (item): item is GameProfile =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as GameProfile).id === 'string' &&
        typeof (item as GameProfile).name === 'string',
    );
    return {
      profiles,
      activeId: typeof parsed.activeId === 'string' ? parsed.activeId : null,
    };
  } catch {
    return { profiles: [], activeId: null };
  }
}

function save(state: Persisted): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 存不下不影响当前会话
  }
}

function applyProfile(profile: GameProfile | null): void {
  if (!profile) {
    return;
  }
  useKeyboardMapStore
    .getState()
    .setJoystick({ x: profile.joystick.centerX, y: profile.joystick.centerY }, profile.joystick.radius);
}

let nextId = 1;
const initial = load();
nextId = Math.max(0, ...initial.profiles.map((profile) => Number(profile.id.replace(/\D/g, '')) || 0)) + 1;
applyProfile(initial.profiles.find((profile) => profile.id === initial.activeId) ?? null);

export const useGameProfileStore = create<GameProfileState>()((set, get) => {
  const persist = (): void => {
    const { profiles, activeId } = get();
    save({ profiles, activeId });
  };

  return {
    profiles: initial.profiles,
    activeId: initial.activeId,

    add: (profile) => {
      const id = `profile_${nextId++}`;
      const next = [...get().profiles, { ...profile, id }];
      set({ profiles: next, activeId: id });
      applyProfile({ ...profile, id });
      persist();
      return id;
    },

    update: (id, patch) => {
      const next = get().profiles.map((profile) => (profile.id === id ? { ...profile, ...patch } : profile));
      set({ profiles: next });
      if (get().activeId === id) {
        applyProfile(next.find((profile) => profile.id === id) ?? null);
      }
      persist();
    },

    remove: (id) => {
      const next = get().profiles.filter((profile) => profile.id !== id);
      const activeId = get().activeId === id ? (next[0]?.id ?? null) : get().activeId;
      set({ profiles: next, activeId });
      applyProfile(next.find((profile) => profile.id === activeId) ?? null);
      persist();
    },

    setActive: (id) => {
      const profile = get().profiles.find((item) => item.id === id) ?? null;
      set({ activeId: profile?.id ?? null });
      applyProfile(profile);
      persist();
    },

    active: () => get().profiles.find((profile) => profile.id === get().activeId) ?? null,
  };
});
