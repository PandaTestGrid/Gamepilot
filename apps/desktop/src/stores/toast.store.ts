/**
 * 右下角 toast：错误不再常驻在顶部条上，而是弹一条在右下角，可关闭、可一键重启引擎。
 *
 * 错误来源和原来的 `ErrorBanner` 一致：引擎旧进程 / 引擎起不来 / 业务错误（连接、录制、运行）。
 * 但显示方式换成 toast：不占布局、不打断、处理完自动消失。
 *
 * 同一个出口也用于「做成了」的反馈（如工作流导出），靠 tone 区分语义，避免各面板另起一套提示。
 */
import { create } from 'zustand';

export interface ToastAction {
  readonly label: string;
  readonly onClick: () => void;
}

/**
 * toast 语气：错误与成功共用同一个出口。
 * 默认 error —— 存量调用点全是失败提示，保持它们不用改；成功反馈显式传 'success'。
 */
export type ToastTone = 'error' | 'success';

export interface ToastItem {
  readonly id: number;
  readonly message: string;
  readonly actions?: readonly ToastAction[];
  readonly tone: ToastTone;
}

interface ToastState {
  readonly toasts: readonly ToastItem[];
  readonly push: (message: string, actions?: readonly ToastAction[], tone?: ToastTone) => number;
  readonly dismiss: (id: number) => void;
}

let nextId = 1;

export const useToastStore = create<ToastState>((set) => ({
  toasts: [],
  push: (message, actions, tone = 'error') => {
    const id = nextId++;
    set((state) => {
      // 同一条错误在多个来源/多轮渲染里重复触发时只留一张；
      // 成功反馈（如导出）是动作回执，再点一次导出必须还能看到提示，所以不做去重。
      if (tone !== 'success' && state.toasts.some((item) => item.message === message)) {
        return state;
      }
      return { toasts: [...state.toasts.slice(-2), { id, message, actions, tone }] };
    });
    return id;
  },
  dismiss: (id) => set((state) => ({ toasts: state.toasts.filter((item) => item.id !== id) })),
}));
