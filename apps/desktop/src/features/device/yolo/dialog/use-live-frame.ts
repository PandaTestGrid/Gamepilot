/**
 * 实时设备帧的叶子订阅（只在需要看实时画面时订阅）。
 *
 * 之前弹窗顶层直接订阅 `frames[deviceId]`：设备 30fps 出帧时整个编辑器（右栏、时间轴、
 * 标注列表）都跟着重渲染。现在订阅下沉到画面舞台：冻结画面模式不再订阅高频帧，
 * 实时检测/录制时也只有舞台自己按帧刷新。
 */
import { useSessionStore } from '@/stores/session.store';
import type { FrameState } from '@/stores/session/types';

export function useLiveFrame(deviceId: string, enabled: boolean): FrameState | undefined {
  return useSessionStore((state) => (enabled && deviceId ? state.frames[deviceId] : undefined));
}
