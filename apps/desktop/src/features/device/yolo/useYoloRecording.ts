import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

import type { RecordingTake } from '@/features/device/yolo/YoloMediaPanels';
import { isUnknownMethodError, staleEngineHint } from '@/lib/engine/engine-methods';
import { messageOf } from '@/lib/errors';
import {
  recordingDelete,
  recordingDropFrames,
  recordingMeta,
  recordingStart,
  recordingStatus,
  recordingStop,
  type RecordingStatusPayload,
} from '@/lib/rpc';

type FrameSource = 'seek' | 'playback' | 'follow' | 'history' | 'prefetch';

interface RecordingOptions {
  deviceId: string;
  mediaSessionId?: string;
  /** 当前实时帧率（按需读取，不订阅：帧率每帧都在抖，订阅会让整棵编辑器 30fps 重渲染）。 */
  getFrameFps?: () => number | undefined;
  setFrameNote: (note: string | null) => void;
  setCursorAt: (position: number) => void;
  setFollowing: (following: boolean) => void;
  setPlaying: (playing: boolean) => void;
  setPreview: (preview: null) => void;
  showFrame: (absolute: number, source: FrameSource) => Promise<void>;
  takingRef: RefObject<RecordingTake | null>;
}

/** Owns manual recordings and their takes; the caller still owns timeline and frame display. */
export function useYoloRecording({
  deviceId,
  mediaSessionId,
  getFrameFps,
  setFrameNote,
  setCursorAt,
  setFollowing,
  setPlaying,
  setPreview,
  showFrame,
  takingRef,
}: RecordingOptions) {
  const [takes, setTakes] = useState<RecordingTake[]>([]);
  const takesRef = useRef<RecordingTake[]>([]);
  const [activeTakeId, setActiveTakeId] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [sampleEvery, setSampleEveryState] = useState(5);
  /** 录制中的「活 take」：引擎边录边落盘，前端轮询 meta 让时间轴实时长出来 */
  const [liveTake, setLiveTake] = useState<RecordingTake | null>(null);
  const liveTakeRef = useRef<RecordingTake | null>(null);
  const liveIndicesRef = useRef<number[]>([]);
  /** 录制是否还在进行：停止瞬间就置 false，挡住还在飞的轮询把光标/状态改回去 */
  const recordingActiveRef = useRef(false);
  const activeRecordingRef = useRef<string | null>(null);
  const recordingBusyRef = useRef(false);
  const takeSeq = useRef(0);
  const setSampleEvery = useCallback((value: number): void => {
    if (
      !recordingActiveRef.current &&
      !recordingBusyRef.current &&
      Number.isInteger(value) &&
      value >= 1 &&
      value <= 300
    )
      setSampleEveryState(value);
  }, []);
  const recordedFpsRef = useRef<number | undefined>(undefined);
  const taking = takes.find((item) => item.id === activeTakeId) ?? null;
  // Increment on reset so a late RPC from the previous dialog session cannot add a take.
  const generationRef = useRef(0);

  useEffect(() => {
    takingRef.current = taking;
  }, [taking, takingRef]);

  const recoverRecording = useCallback(
    (status: RecordingStatusPayload): boolean => {
      if (!status.active || !status.recordingId) return false;
      activeRecordingRef.current = status.recordingId;
      recordingActiveRef.current = true;
      liveIndicesRef.current = [];
      const interval = status.sampleEvery ?? sampleEvery;
      if (status.sampleEvery) setSampleEveryState(status.sampleEvery);
      const fps = getFrameFps?.();
      recordedFpsRef.current = typeof fps === 'number' && fps > 0 ? fps / interval : undefined;
      setRecording(true);
      setFrameNote('已恢复正在进行的录制，可点击停止保存');
      return true;
    },
    [getFrameFps, sampleEvery, setFrameNote],
  );
  const recoverRef = useRef(recoverRecording);
  useEffect(() => {
    recoverRef.current = recoverRecording;
  }, [recoverRecording]);

  // Reopening/remounting must reconcile with engine-owned recording state.
  // 编辑数据集（mediaSessionId）时录制属于别的设备会话，不认领、也不去轮询它的帧。
  useEffect(() => {
    let disposed = false;
    if (deviceId && !mediaSessionId)
      void recordingStatus(deviceId)
        .then((status) => {
          if (!disposed && !recordingBusyRef.current && !recordingActiveRef.current) {
            recoverRef.current(status);
          }
        })
        .catch(() => undefined); // Older engines still support normal start/stop.
    return () => {
      disposed = true;
      generationRef.current += 1;
      const active = activeRecordingRef.current;
      activeRecordingRef.current = null;
      recordingActiveRef.current = false;
      // Stop only the recording owned here; do not delete captured material.
      if (active) void recordingStop(deviceId, active).catch(() => undefined);
    };
  }, [deviceId, mediaSessionId]);

  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => setRecordSeconds((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [recording]);

  // 录制中轮询引擎的录屏 meta：时间轴边录边长，不用等停止才看到帧。
  // 同时把 takingRef 指到活 take，这样录制中拖动时间轴也能按 recordingId 取回那一帧。
  useEffect(() => {
    if (!recording) return;
    const recordingId = activeRecordingRef.current;
    if (!recordingId) return;
    const generation = generationRef.current;
    let cancelled = false;
    let busy = false;
    const tick = async (): Promise<void> => {
      if (busy || !recordingActiveRef.current || cancelled || generation !== generationRef.current) return;
      busy = true;
      try {
        const gathered: number[] = [];
        // 从上次拿到的最后一帧往后翻页：录制久了也不用每轮从头扫
        let afterIndex: number | undefined = liveIndicesRef.current.at(-1);
        for (let page = 0; page < 20; page += 1) {
          const result = await recordingMeta(deviceId, recordingId, afterIndex);
          if (!recordingActiveRef.current || cancelled || generation !== generationRef.current) return;
          gathered.push(...(result.indices ?? []));
          if (!result.hasMore || result.nextAfterIndex == null || result.nextAfterIndex === afterIndex) {
            break;
          }
          afterIndex = result.nextAfterIndex;
        }
        const lastKnown = liveIndicesRef.current.at(-1) ?? -1;
        const appended = gathered.filter((index) => index > lastKnown);
        if (appended.length === 0) return;
        const nextIndices = liveIndicesRef.current.concat(appended);
        liveIndicesRef.current = nextIndices;
        const live: RecordingTake = {
          id: `live-${recordingId}`,
          recordingId,
          label: '录制中',
          indices: nextIndices,
          createdAt: Date.now(),
          fps: recordedFpsRef.current,
        };
        liveTakeRef.current = live;
        takingRef.current = live;
        setLiveTake(live);
      } catch {
        // 旧引擎/暂时读不到：下一轮再试，不打断录制
      } finally {
        busy = false;
      }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 350);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [deviceId, recording, takingRef]);

  const toggleRecording = useCallback(async (): Promise<void> => {
    if (recordingBusyRef.current) return;
    recordingBusyRef.current = true;
    const generation = generationRef.current;
    try {
      if (!recording) {
        if (!deviceId) {
          setFrameNote('请先连接设备');
          return;
        }
        try {
          const result = await recordingStart(deviceId, sampleEvery);
          if (generation !== generationRef.current) {
            void recordingStop(deviceId, result.recordingId)
              .then(() => recordingDelete(deviceId, result.recordingId))
              .catch(() => undefined);
            return;
          }
          activeRecordingRef.current = result.recordingId;
          liveIndicesRef.current = [];
          const fps = getFrameFps?.();
          recordedFpsRef.current = typeof fps === 'number' && fps > 0 ? fps / sampleEvery : undefined;
          // 仅开始后台采集，保留当前画面跟随、回放和交互状态。
          recordingActiveRef.current = true;
          setRecording(true);
          setRecordSeconds(0);
          setFrameNote(null);
        } catch (caught) {
          if (generation === generationRef.current) {
            const detail = messageOf(caught);
            if (detail.includes('已有正在进行的录屏')) {
              try {
                const status = await recordingStatus(deviceId);
                if (generation === generationRef.current && recoverRecording(status)) return;
              } catch {
                /* Keep the original failure visible if discovery is unsupported. */
              }
            }
            setFrameNote(
              isUnknownMethodError(detail) ? staleEngineHint(['recording.start']) : `无法开始录制：${detail}`,
            );
          }
        }
        return;
      }
      const recordingId = activeRecordingRef.current;
      if (!recordingId) return;
      try {
        await recordingStop(deviceId, recordingId);
      } catch (caught) {
        // A rejected stop is not proof that the engine stopped. Keep its ID and Stop reachable.
        let confirmedStopped = false;
        try {
          const status = await recordingStatus(deviceId);
          confirmedStopped = !status.active || status.recordingId !== recordingId;
        } catch {
          /* Without confirmation retain the Stop action for retry. */
        }
        if (!confirmedStopped) {
          if (generation === generationRef.current) {
            setFrameNote(`停止录制失败，可再次点击停止：${messageOf(caught)}`);
          }
          return;
        }
      }
      if (generation !== generationRef.current) return;
      recordingActiveRef.current = false;
      setRecording(false);
      activeRecordingRef.current = null;
      try {
        const indices: number[] = [];
        let afterIndex: number | undefined;
        while (true) {
          if (generation !== generationRef.current) {
            void recordingDelete(deviceId, recordingId).catch(() => undefined);
            return;
          }
          const page = await recordingMeta(deviceId, recordingId, afterIndex);
          indices.push(...(page.indices ?? []));
          if (!page.hasMore || page.nextAfterIndex == null || page.nextAfterIndex === afterIndex) break;
          afterIndex = page.nextAfterIndex;
        }
        if (generation !== generationRef.current) {
          void recordingDelete(deviceId, recordingId).catch(() => undefined);
          return;
        }
        if (indices.length === 0) {
          await recordingDelete(deviceId, recordingId);
          liveTakeRef.current = null;
          setLiveTake(null);
          if (generation === generationRef.current) {
            setFrameNote('录制结束：没有拿到帧（先让画面出帧再录）');
          }
          return;
        }
        takeSeq.current += 1;
        const take: RecordingTake = {
          id: `take-${Date.now()}`,
          recordingId,
          label: `录制 ${takeSeq.current}`,
          indices,
          createdAt: Date.now(),
          fps: recordedFpsRef.current,
        };
        takesRef.current = [take, ...takesRef.current];
        takingRef.current = take;
        liveTakeRef.current = null;
        liveIndicesRef.current = [];
        setLiveTake(null);
        setTakes(takesRef.current);
        setActiveTakeId(take.id);
        // 保存只更新录制列表；不抢画面、不冻结实时、不覆盖正在标注的参考帧。
        if (generation === generationRef.current) {
          setFrameNote(`已保存 ${take.label}（${indices.length} 帧）`);
        }
      } catch (caught) {
        liveTakeRef.current = null;
        setLiveTake(null);
        if (generation === generationRef.current) {
          setFrameNote(`录制失败：${messageOf(caught)}`);
        } else {
          void recordingDelete(deviceId, recordingId).catch(() => undefined);
        }
      }
    } finally {
      if (generation === generationRef.current) recordingBusyRef.current = false;
    }
  }, [deviceId, getFrameFps, recording, sampleEvery, setFrameNote, takingRef, recoverRecording]);

  const selectTake = useCallback(
    (id: string): void => {
      const take = takesRef.current.find((item) => item.id === id);
      if (!take || take.indices.length === 0) return;
      takingRef.current = take;
      setActiveTakeId(id);
      setFollowing(false);
      setPlaying(false);
      setPreview(null);
      setCursorAt(take.indices.length - 1);
      const last = take.indices[take.indices.length - 1];
      if (last !== undefined) void showFrame(last, 'history');
    },
    [setCursorAt, setFollowing, setPlaying, setPreview, showFrame, takingRef],
  );

  const removeTake = useCallback(
    (id: string): void => {
      const recordingId = takesRef.current.find((item) => item.id === id)?.recordingId;
      if (recordingId)
        void recordingDelete(mediaSessionId ?? deviceId, recordingId).catch((error: unknown) =>
          setFrameNote(messageOf(error)),
        );
      takesRef.current = takesRef.current.filter((item) => item.id !== id);
      setTakes(takesRef.current);
      if (takingRef.current?.id === id) {
        takingRef.current = null;
        setActiveTakeId(null);
        setCursorAt(0);
      }
    },
    [deviceId, mediaSessionId, setFrameNote, setCursorAt, takingRef],
  );

  /** 删除选中区间的帧；返回剩余帧号（空 = 整条已删空）。 */
  const dropFrames = useCallback(
    async (frames: readonly number[]): Promise<number[]> => {
      const take = takingRef.current;
      if (!take || frames.length === 0) return take?.indices ?? [];
      let payload;
      try {
        payload = await recordingDropFrames(mediaSessionId ?? deviceId, take.recordingId, frames);
      } catch (error) {
        if (isUnknownMethodError(messageOf(error))) {
          throw new Error(
            `${staleEngineHint(['recording.dropFrames'])}。当前录像未删除；重启前请先保存标注，临时录像会被清理。`,
            { cause: error },
          );
        }
        throw error;
      }
      const next = payload.indices ?? [];
      const updated: RecordingTake = { ...take, indices: next };
      takesRef.current = takesRef.current.map((item) => (item.id === take.id ? updated : item));
      setTakes(takesRef.current);
      if (next.length === 0) {
        takingRef.current = null;
        setActiveTakeId(null);
      } else {
        takingRef.current = updated;
      }
      return next;
    },
    [deviceId, mediaSessionId, takingRef],
  );

  /** Called by the parent session reset; discards recordings belonging to the old session. */
  const resetRecordings = useCallback(
    (retainedIds: ReadonlySet<string> = new Set()): void => {
      generationRef.current += 1;
      recordingActiveRef.current = false;
      recordingBusyRef.current = false;
      const active = activeRecordingRef.current;
      activeRecordingRef.current = null;
      if (active && !retainedIds.has(active)) {
        void recordingStop(deviceId, active)
          .then(() => recordingDelete(deviceId, active))
          .catch(() => undefined);
      }
      for (const take of takesRef.current) {
        if (!retainedIds.has(take.recordingId))
          void recordingDelete(mediaSessionId ?? deviceId, take.recordingId).catch(() => undefined);
      }
      takesRef.current = [];
      takingRef.current = null;
      liveTakeRef.current = null;
      liveIndicesRef.current = [];
      setLiveTake(null);
      setTakes([]);
      setActiveTakeId(null);
      setRecording(false);
      setRecordSeconds(0);
    },
    [deviceId, mediaSessionId, takingRef],
  );

  const restoreTakes = useCallback(
    (next: RecordingTake[], activeId: string | null): void => {
      resetRecordings(new Set(next.map((take) => take.recordingId)));
      takesRef.current = next;
      setTakes(next);
      setActiveTakeId(activeId);
      takingRef.current = next.find((take) => take.id === activeId) ?? null;
      takeSeq.current = next.reduce(
        (max, take) => Math.max(max, Number(take.id.replace(/^take-/, '')) || 0),
        0,
      );
    },
    [resetRecordings, takingRef],
  );

  return {
    takes,
    takesRef,
    activeTakeId,
    recording,
    recordSeconds,
    sampleEvery,
    setSampleEvery,
    liveTake,
    activeRecordingRef,
    recordingBusyRef,
    takeSeq,
    taking,
    takingRef,
    toggleRecording,
    selectTake,
    removeTake,
    dropFrames,
    resetRecordings,
    restoreTakes,
  };
}
