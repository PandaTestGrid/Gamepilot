/** 示范数据采集状态：录制中/已保存位置；采集本身在 demo-recorder。 */
import { create } from 'zustand';

import { startDemoRecording, type DemoRecorder } from '@/lib/ai/demo-recorder';
import { useActionModelStore } from '@/stores/actionModel.store';
import { useDeviceStore } from '@/stores/device.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';
import { useGameProfileStore } from '@/stores/gameProfile.store';

interface DemoRecorderState {
  readonly running: boolean;
  readonly paused: boolean;
  readonly resetting: boolean;
  readonly reset: () => Promise<void>;
  readonly count: number;
  readonly trail: { dx: number; dy: number; yaw?: number }[];
  readonly lastAction: string;
  readonly dir: string | null;
  readonly error: string | null;
  readonly start: () => void;
  readonly pause: () => void;
  readonly resume: () => void;
  /** 暂停当前录制并取得全部动作（包括未落盘样本）。 */
  readonly pauseForReplay: () => string[];
  readonly stop: () => Promise<void>;
}

let recorder: DemoRecorder | null = null;

export const useDemoRecorderStore = create<DemoRecorderState>()((set, get) => ({
  running: false,
  paused: false,
  resetting: false,
  reset: async () => {
    if (get().resetting || !get().running) return;
    const current = recorder;
    set({ resetting: true, paused: true, error: null });
    try {
      await current?.reset();
      if (recorder !== current || !get().running) return;
      useKeyboardMapStore.getState().turnCamera(0);
      useKeyboardMapStore.setState({ cameraYaw: 0 });
      set({ paused: false, count: 0, trail: [], lastAction: '', dir: null });
    } catch (error) {
      if (recorder !== current || !get().running) return;
      const message = error instanceof Error ? error.message : String(error);
      const staleEngine = message.includes('dataset.save action') && !message.includes('reset/stop');
      set({
        paused: true,
        error: staleEngine ? '当前引擎不支持重置，请在「工具 → 重启引擎」后重新录制' : `重置失败：${message}`,
      });
    } finally {
      set({ resetting: false });
    }
  },
  count: 0,
  trail: [],
  lastAction: '',
  dir: null,
  error: null,
  start: () => {
    if (get().running || recorder) return;
    const device = useDeviceStore.getState();
    const deviceId = device.activeId;
    const target = device.devices.find((item) => item.id === deviceId);
    if (!deviceId || !target || target.status !== 'connected') {
      set({ error: '需要先连接一台设备' });
      return;
    }
    const profiles = useGameProfileStore.getState();
    const profile = profiles.profiles.find((item) => item.id === profiles.activeId);
    if (!profile) {
      set({ error: '需要先启用一个游戏档案（键盘映射）' });
      return;
    }
    recorder = startDemoRecording(
      deviceId,
      profile,
      useActionModelStore.getState().config.gameRules,
      (count, vector, action) =>
        set((state) => ({ count, trail: [...state.trail, vector], lastAction: action })),
      (message) => {
        recorder = null;
        set({ running: false, error: `无法开始录制：${message}（引擎可能还没重启）` });
      },
    );
    useKeyboardMapStore.getState().turnCamera(0);
    useKeyboardMapStore.setState({ cameraYaw: 0 });
    set({ running: true, paused: false, count: 0, trail: [], lastAction: '', dir: null, error: null });
  },
  pause: () => {
    recorder?.pause();
    set({ paused: true });
  },
  resume: () => {
    if (get().resetting) return;
    recorder?.resume();
    set({ paused: false });
  },
  pauseForReplay: () => {
    if (!get().running || !recorder) return [];
    get().pause();
    return recorder.getActions();
  },
  stop: async () => {
    const current = recorder;
    recorder = null;
    set({ running: false, paused: false });
    if (!current) return;
    try {
      const result = await current.stop();
      set({ dir: result?.dir ?? null, error: result ? null : '录制没有保存（没有取到画面）' });
    } catch (error) {
      set({ error: `保存示范失败：${error instanceof Error ? error.message : String(error)}` });
    }
  },
}));
