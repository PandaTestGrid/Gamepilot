import { create } from 'zustand';

import type { NormRect } from '@/types';

/**
 * 导航模块与画面栏之间的「框选小地图」协调。
 *
 * 框选发生在左侧画面（只有 ScreenPane 知道画面缩放/黑边），结果要回到导航模块，
 * 所以用一次性的 Promise：`requestRoiPick()` 挂起，画面拖完框调用 `commitRoi` 兑现。
 */
interface NavigationState {
  readonly captureOverlay: { deviceId: string; roi: NormRect } | null;
  readonly setCaptureOverlay: (overlay: { deviceId: string; roi: NormRect } | null) => void;
  readonly roiPickActive: boolean;
  /** 进入框选；用户取消（Esc / 取消按钮 / 重新请求）时 resolve(null)。 */
  readonly requestRoiPick: () => Promise<NormRect | null>;
  readonly commitRoi: (roi: NormRect) => void;
  readonly cancelRoiPick: (request?: Promise<NormRect | null>) => void;
}

let pendingResolve: ((roi: NormRect | null) => void) | null = null;
let pendingRequest: Promise<NormRect | null> | null = null;

export const useNavigationStore = create<NavigationState>((set) => ({
  captureOverlay: null,
  setCaptureOverlay: (captureOverlay) => set({ captureOverlay }),
  roiPickActive: false,
  requestRoiPick: () => {
    // 连续点两次「框选」：上一次的等待直接作废，不留下两个悬挂的 Promise
    pendingResolve?.(null);
    const request = new Promise<NormRect | null>((resolve) => {
      pendingResolve = resolve;
    });
    pendingRequest = request;
    set({ roiPickActive: true });
    return request;
  },
  commitRoi: (roi) => {
    const resolve = pendingResolve;
    pendingResolve = null;
    pendingRequest = null;
    set({ roiPickActive: false });
    resolve?.(roi);
  },
  cancelRoiPick: (request) => {
    // A stale owner must not cancel another panel's newer picker.
    if (request && pendingRequest !== request) return;
    const resolve = pendingResolve;
    pendingResolve = null;
    pendingRequest = null;
    set({ roiPickActive: false });
    resolve?.(null);
  },
}));
