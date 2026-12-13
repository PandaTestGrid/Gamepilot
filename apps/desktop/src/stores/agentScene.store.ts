/**
 * AI 会话的场景判定：2D / 3D。
 *
 * 3D 与 2D 的操作方式完全不同（持续摇杆 vs 点按、视角独立 vs 固定），
 * 技能按这个场景过滤后再注入，模型才不会把 2D 的点击规则套到 3D 走位上。
 * 每个会话重新判定：newChat / 恢复历史时重置为 unknown。
 */
import { create } from 'zustand';

export type Scene = 'unknown' | '2d' | '3d';

interface AgentSceneState {
  readonly scene: Scene;
  readonly reason: string;
  readonly setScene: (scene: '2d' | '3d', reason: string) => void;
  readonly reset: () => void;
}

export const useAgentSceneStore = create<AgentSceneState>()((set) => ({
  scene: 'unknown',
  reason: '',
  setScene: (scene, reason) => set({ scene, reason }),
  reset: () => set({ scene: 'unknown', reason: '' }),
}));
