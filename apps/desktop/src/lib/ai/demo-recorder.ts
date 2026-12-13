/**
 * 示范数据采集：按固定间隔取画面，同时记录用户此刻按住的键。
 *
 * 只用键盘映射（W/A/S/D + 已映射动作键）——不录制屏幕坐标，
 * 也不在录制期间执行任何输入：记录的是用户自己玩出来的操作。
 */
import { appendDatasetFrames, resetDataset, startDataset, stopDataset } from '@/lib/rpc/datasets';
import { capturedAction, keysToVector, type CapturedState } from '@/lib/ai/demo-dataset';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';
import { buildKeyBindings } from '@/lib/ai/gamescaling';
import { encodeFrame } from '@/lib/ai/action-frame';
import { fetchFrame } from '@/lib/rpc';
import type { GameProfile } from '@/stores/gameProfile.store';

/** 采样间隔：200ms 与模型的动作粒度一致，训练样本更贴近推理时的节奏。 */
export const SAMPLE_MS = 200;
const FLUSH_BATCH = 10;

export interface DemoRecorder {
  readonly stop: () => Promise<{ dir: string; count: number } | null>;
  /** 暂停采样（画面/按键都不再落盘），不结束这段录制。 */
  readonly pause: () => void;
  readonly resume: () => void;
  readonly reset: () => Promise<void>;
  /** 包含已落盘和尚未落盘的动作；返回副本，不保留画面。 */
  readonly getActions: () => string[];
}

/** 开始录制；调用方负责起停（面板按钮）。 */
export function startDemoRecording(
  deviceId: string,
  profile: GameProfile,
  task: string,
  onSample: (count: number, vector: { dx: number; dy: number; yaw: number }, action: string) => void,
  onError: (message: string) => void,
): DemoRecorder {
  const buttons = profile.buttons ?? [];
  const keyBindings = buildKeyBindings(buttons);
  let cancelled = false;
  let paused = false;
  let captureVersion = 0;
  const actions: string[] = [];
  let count = 0;
  let buffer: { image: string; action: string; t: number }[] = [];
  let datasetId: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  let pendingWrite: Promise<void> = Promise.resolve();
  let resetting: Promise<void> | null = null;
  const flush = (): Promise<void> => {
    if (!datasetId || buffer.length === 0) return pendingWrite;
    const batch = buffer;
    const id = datasetId;
    buffer = [];
    pendingWrite = pendingWrite
      .catch(() => undefined)
      .then(async () => {
        await appendDatasetFrames(id, count, batch);
        count += batch.length;
      });
    return pendingWrite;
  };

  const tick = async (): Promise<void> => {
    if (cancelled) return;
    timer = setTimeout(() => void tick(), SAMPLE_MS);
    if (paused) return; // 暂停期间不取帧、不落盘，但这段录制继续
    const version = captureVersion;
    try {
      const frame = await fetchFrame(deviceId);
      if (!frame || cancelled || paused || version !== captureVersion) return;
      const encoded = await encodeFrame(frame, 480);
      // pause 后即使取帧/编码才完成，也不能把回放产生的按键录进去。
      if (cancelled || paused || version !== captureVersion) return;
      const state = useKeyboardMapStore.getState();
      const captured: CapturedState = { keys: state.pressedKeys, vector: state.vector };
      const vector = state.vector.dx || state.vector.dy ? state.vector : keysToVector(state.pressedKeys);
      const action = capturedAction(captured, buttons);
      actions.push(action);
      buffer.push({
        image: encoded.base64,
        action,
        t: performance.now(),
      });
      onSample(count + buffer.length, { ...vector, yaw: useKeyboardMapStore.getState().cameraYaw }, action);
      if (buffer.length >= FLUSH_BATCH) await flush();
    } catch {
      // 单帧失败不打断录制；连续失败由停止/设备断开暴露
    }
  };

  const started = (async () => {
    try {
      const started = await startDataset(task, keyBindings, SAMPLE_MS);
      if (cancelled) return;
      datasetId = started.datasetId;
      timer = setTimeout(() => void tick(), SAMPLE_MS);
    } catch (error) {
      // 引擎没重启（没有 dataset.save）时这里会失败，必须让用户看见，而不是静默空录。
      onError(error instanceof Error ? error.message : String(error));
    }
  })();

  return {
    getActions: () => [...actions],
    pause: () => {
      paused = true;
      captureVersion += 1;
    },
    resume: () => {
      if (!resetting && !cancelled) paused = false;
    },
    reset: () => {
      if (resetting) return resetting;
      if (cancelled) return Promise.resolve();
      paused = true;
      captureVersion += 1;
      // 先暂停并等待引擎确认清空；旧引擎拒绝 reset 时必须保留原录制。
      resetting = (async () => {
        await started;
        await pendingWrite.catch(() => undefined); // Erase partially failed appends once settled.
        if (!datasetId) throw new Error('录制尚未建立数据集');
        await resetDataset(datasetId);
        buffer = [];
        actions.length = 0;
        count = 0;
        if (!cancelled) paused = false;
      })().finally(() => {
        resetting = null;
      });
      return resetting;
    },
    stop: async () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      await resetting?.catch(() => undefined);
      await started;
      await flush().catch(() => undefined);
      if (!datasetId) return null;
      return stopDataset(datasetId, count);
    },
  };
}
