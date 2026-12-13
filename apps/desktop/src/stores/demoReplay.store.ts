/** 重放示范到设备；暂停保留采样位置，重置回到起点，停止释放当前回放。 */
import { create } from 'zustand';

import { buildReplayPlan, REPLAY_STEP_MS, sampleKeys } from '@/lib/ai/demo-replay';
import { keysToVector } from '@/lib/ai/demo-dataset';
import type { TrailVector } from '@/lib/ai/demo-trail';
import { runKeyboardControl } from '@/lib/ai/keyboard-control';
import { listDatasets, readDataset } from '@/lib/rpc/datasets';
import { useActionModelStore } from '@/stores/actionModel.store';
import { useDemoRecorderStore } from '@/stores/demoRecorder.store';
import { useDemoReviewStore } from '@/stores/demoReview.store';
import { useDeviceStore } from '@/stores/device.store';
import { useGameProfileStore } from '@/stores/gameProfile.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';

interface DemoReplayState {
  readonly replaying: boolean;
  readonly paused: boolean;
  readonly progress: number;
  readonly total: number;
  readonly trail: readonly TrailVector[];
  readonly playedSamples: number;
  readonly error: string | null;
  readonly stopReplay: () => void;
  readonly pauseReplay: () => void;
  readonly resumeReplay: () => Promise<void>;
  readonly resetReplay: () => void;
  readonly replay: () => Promise<void>;
  readonly replayDirect: () => Promise<void>;
}

let controller: AbortController | null = null;
/** 等待上一个计划的 finally 释放设备输入，再启动恢复计划。 */
let pendingPlan: Promise<string> | null = null;
let saved: { actions: readonly string[]; deviceId: string; profileId: string } | null = null;

function replayProfile() {
  if (useActionModelStore.getState().running) {
    throw new Error('先停止操作模型再重放，否则两套输入会抢同一个摇杆');
  }
  if (useKeyboardMapStore.getState().editing) throw new Error('键位编辑中，先结束编辑');
  const device = useDeviceStore.getState();
  const target = device.devices.find((item) => item.id === device.activeId);
  if (!target || target.status !== 'connected') throw new Error('需要先连接一台设备');
  const profiles = useGameProfileStore.getState();
  const profile = profiles.profiles.find((item) => item.id === profiles.activeId);
  if (!profile) throw new Error('需要先启用一个游戏档案（键盘映射）');
  return { deviceId: target.id, profile };
}

export const useDemoReplayStore = create<DemoReplayState>()((set, get) => {
  const cancel = (): void => {
    controller?.abort();
    controller = null;
  };
  // 保存加载入口：暂停可能发生在 readDataset 返回前，此时还没有 saved.actions。
  let loadSource: (() => Promise<readonly string[]>) | null = null;
  const run = async (loadActions: () => Promise<readonly string[]>, resume = false): Promise<void> => {
    if (get().replaying && !get().paused) return;
    if (!resume) loadSource = loadActions;
    const cached = resume ? saved : null;
    const offset = cached ? get().playedSamples : 0;
    const current = new AbortController();
    controller = current;
    const { signal } = current;
    let timer: ReturnType<typeof setInterval> | null = null;
    const clearTimer = (): void => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    signal.addEventListener('abort', clearTimer, { once: true });
    const isCurrent = (): boolean => controller === current && !signal.aborted;
    if (!cached) saved = null;
    set(
      cached
        ? { replaying: true, paused: false, error: null }
        : { replaying: true, paused: false, progress: 0, total: 0, trail: [], playedSamples: 0, error: null },
    );
    try {
      if (cached) {
        const previous = pendingPlan;
        await previous?.catch(() => undefined);
      }
      if (!isCurrent()) return;
      const initial = replayProfile();
      if (cached && (cached.deviceId !== initial.deviceId || cached.profileId !== initial.profile.id)) {
        throw new Error('设备或游戏档案已切换，请重新回放');
      }
      const actions = cached?.actions ?? (await loadActions());
      if (!isCurrent()) return;
      const target = replayProfile();
      if (target.deviceId !== initial.deviceId || target.profile.id !== initial.profile.id) {
        throw new Error('设备或游戏档案已切换，请重新回放');
      }
      if (actions.length === 0) throw new Error('这段示范没有可重放的帧');
      const buttons = target.profile.buttons ?? [];
      // 判断整段是否可重放，不能把「继续时已到结尾/只剩松手」当成整段没有按键。
      const fullPlan = buildReplayPlan(actions, buttons);
      if (fullPlan.length === 0) throw new Error('这段示范里没有按键动作可以重放');
      const chunks = offset === 0 ? fullPlan : buildReplayPlan(actions.slice(offset), buttons);
      const trail = actions.map((action) => keysToVector(sampleKeys(action, buttons)));
      saved = { actions, deviceId: target.deviceId, profileId: target.profile.id };
      const recording = useDemoRecorderStore.getState();
      if (recording.running) recording.pause();
      set({ total: chunks.length, progress: 0, trail });
      for (const [index, chunk] of chunks.entries()) {
        if (!isCurrent()) break;
        const { sampleCount, events } = chunk;
        const sampleOffset = offset + chunk.sampleOffset;
        const startedAt = performance.now();
        set({ playedSamples: sampleOffset });
        timer = setInterval(() => {
          if (!isCurrent()) return;
          const elapsedSamples = Math.floor((performance.now() - startedAt) / REPLAY_STEP_MS);
          set({ playedSamples: sampleOffset + Math.min(sampleCount, elapsedSamples) });
        }, REPLAY_STEP_MS);
        const plan = runKeyboardControl({ mode: 'mapped', events }, signal, { allowBackground: true });
        pendingPlan = plan;
        try {
          await plan;
        } finally {
          if (pendingPlan === plan) pendingPlan = null;
          clearTimer();
        }
        if (!isCurrent()) break;
        set({ progress: index + 1, playedSamples: sampleOffset + sampleCount });
      }
      if (isCurrent()) set({ playedSamples: actions.length });
    } catch (error) {
      if (isCurrent()) set({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      clearTimer();
      signal.removeEventListener('abort', clearTimer);
      if (controller === current) {
        controller = null;
        set({ replaying: false });
      }
    }
  };

  return {
    replaying: false,
    paused: false,
    progress: 0,
    total: 0,
    trail: [],
    playedSamples: 0,
    error: null,
    stopReplay: () => {
      cancel();
      saved = null;
      loadSource = null;
      set({ replaying: false, paused: false });
    },
    pauseReplay: () => {
      if (!get().replaying || get().paused) return;
      cancel();
      set({ replaying: true, paused: true });
    },
    resumeReplay: () =>
      loadSource ? run(loadSource, true) : get().paused ? get().replayDirect() : Promise.resolve(),
    resetReplay: () => {
      cancel();
      set({ replaying: false, paused: true, playedSamples: 0, progress: 0, error: null });
    },
    replay: () =>
      run(() => Promise.resolve(useDemoReviewStore.getState().samples.map((item) => item.action))),
    replayDirect: () =>
      run(async () => {
        const recording = useDemoRecorderStore.getState();
        if (recording.running) return recording.pauseForReplay();
        const { datasets } = await listDatasets();
        const latest = datasets.filter((item) => item.count > 0).sort((a, b) => b.startedAt - a.startedAt)[0];
        if (!latest) throw new Error('没有可回放的已保存示范');
        const { samples } = await readDataset(latest.datasetId);
        return samples.map((item) => item.action);
      }, get().paused),
  };
});
