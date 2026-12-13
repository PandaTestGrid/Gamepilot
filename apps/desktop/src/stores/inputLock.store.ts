/**
 * 设备输入锁：一台设备同一时刻只允许一个"输入所有者"。
 *
 * 引擎侧后台任务/工作流有自己的锁；前端这把锁负责 AI 工具与手动控制之间的协调，
 * 并在状态栏/审计里可解释"现在是谁在操作这台设备"。
 */
import { create } from 'zustand';

export type InputOwner = 'agent' | 'manual' | 'background' | 'workflow';

export interface InputLockInfo {
  readonly owner: InputOwner;
  readonly label: string;
  readonly since: number;
}

interface InputLockState {
  readonly owners: Readonly<Record<string, InputLockInfo>>;
  /** 尝试把某台设备的输入给 owner；已有其他 owner 时返回 false。 */
  readonly acquire: (deviceId: string, owner: InputOwner, label?: string) => boolean;
  readonly release: (deviceId: string, owner: InputOwner) => void;
  readonly ownerOf: (deviceId: string) => InputLockInfo | null;
  readonly clear: () => void;
}

export const useInputLockStore = create<InputLockState>()((set, get) => ({
  owners: {},

  acquire: (deviceId, owner, label = '') => {
    const current = get().owners[deviceId];
    if (current && current.owner !== owner) {
      return false;
    }
    set((state) => ({
      owners: { ...state.owners, [deviceId]: { owner, label, since: Date.now() } },
    }));
    return true;
  },

  release: (deviceId, owner) => {
    const current = get().owners[deviceId];
    if (!current || current.owner !== owner) {
      return;
    }
    set((state) => {
      const next = { ...state.owners };
      delete next[deviceId];
      return { owners: next };
    });
  },

  ownerOf: (deviceId) => get().owners[deviceId] ?? null,

  clear: () => set({ owners: {} }),
}));
