/**
 * YOLO 弹窗的会话装载与保存（从 use-yolo-dialog 拆出）：
 * 播放/跟随/跳帧、按编辑读示例（recognizer.detail）、按新建读历史帧、打开时重置会话、保存。
 * 帧读写复用 `useYoloFrames` 的 captureSnapshot/showFrame/refs，不重复实现。
 */
import { type Dispatch, type RefObject, type SetStateAction, useCallback, useEffect, useRef } from 'react';

import type { RecordingTake } from '@/features/device/yolo/YoloMediaPanels';
import {
  MARK_COLORS,
  PREFETCH_AHEAD,
  type ExampleMark,
  type FrameSource,
  type Snapshot,
  type YoloPreviewResult,
} from '@/features/device/yolo/dialog/types';
import type { FrameMediaStore } from '@/features/device/yolo/dialog/frame-media-store';
import { messageOf } from '@/lib/errors';
import { frameMeta, recognizerDetail } from '@/lib/rpc';
import type { useSessionStore } from '@/stores/session.store';
import type { NormRect } from '@/types';
import type { YoloTextPrompt } from '@/lib/rpc/recognizers';
import { validTextPrompts } from './reference-data';
import { cloneDatasetMarks, type DatasetEditorOptions } from './editor-mode';

type SessionStoreState = ReturnType<typeof useSessionStore.getState>;

export interface YoloSessionControls extends DatasetEditorOptions {
  deviceId: string;
  open: boolean;
  editLabel: string | null;
  isEditMode: boolean;
  /** 训练模型模式：保存时把勾选的检测类别写进 spec.classes（一个目标可以绑多类） */
  detectMode: boolean;
  /** fixed 模式下勾选的检测类别 */
  detectionClasses: readonly string[];
  /** 编辑已有识别器时把 spec.classes 恢复进勾选；重置时传 null */
  setDetectClasses: (classes: readonly string[] | null) => void;
  annotationMode: boolean;
  textPrompts: YoloTextPrompt[];
  setTextPrompts: Dispatch<SetStateAction<YoloTextPrompt[]>>;
  allMarks: readonly ExampleMark[];
  setDataLoaded: Dispatch<SetStateAction<boolean>>;
  onClose: () => void;
  sessionRef: RefObject<number>;
  previewIdRef: RefObject<string>;
  frameSeqRef: RefObject<number>;
  bufferRef: RefObject<{ indices: number[] } | null>;
  lastIndexRef: RefObject<number | null>;
  /** 帧/缩略图缓存（外部 store）：重置会话时整体清空。 */
  media: FrameMediaStore;
  resetMarking: () => void;
  restoreDatasetMarks?: (marks: ExampleMark[]) => void;
  restoreDatasetRecordings?: (takes: RecordingTake[], activeId: string | null) => void;
  datasetRecordings?: readonly RecordingTake[];
  setLabelOverride: Dispatch<SetStateAction<string | null>>;
  setConf: Dispatch<SetStateAction<number>>;
  setSearch: Dispatch<SetStateAction<'region' | 'full'>>;
  setRoi: Dispatch<SetStateAction<NormRect | null>>;
  setImgsz: Dispatch<SetStateAction<number>>;
  setTile: Dispatch<SetStateAction<boolean>>;
  setTileSize: Dispatch<SetStateAction<number>>;
  setIou: Dispatch<SetStateAction<number>>;
  setMarks: Dispatch<SetStateAction<ExampleMark[]>>;
  setRunning: Dispatch<SetStateAction<boolean>>;
  setPreview: Dispatch<SetStateAction<YoloPreviewResult | null>>;
  setSaving: Dispatch<SetStateAction<boolean>>;
  setSnapshot: Dispatch<SetStateAction<Snapshot | null>>;
  setFollowing: Dispatch<SetStateAction<boolean>>;
  setPlaying: Dispatch<SetStateAction<boolean>>;
  setCursorAt: (position: number) => void;
  setLocalError: Dispatch<SetStateAction<string | null>>;
  setFrameNote: Dispatch<SetStateAction<string | null>>;
  setModelNote: Dispatch<SetStateAction<string | null>>;
  captureSnapshot: (keepPreview?: boolean) => void;
  showFrame: (absolute: number, source: FrameSource, recordingIdOverride?: string) => Promise<void>;
  resetRecordings: () => void;
  canSave: boolean;
  label: string;
  enabledMarks: readonly ExampleMark[];
  conf: number;
  search: 'region' | 'full';
  imgsz: number;
  tile: boolean;
  tileSize: number;
  roi: NormRect | null;
  running: boolean;
  create: SessionStoreState['createYoloRecognizer'];
  update: SessionStoreState['updateYoloRecognizer'];
  timelineTake: RecordingTake | null;
  playbackFps: number;
  playbackRange?: readonly [number, number] | null;
  cursorRef: RefObject<number>;
  playing: boolean;
  following: boolean;
  /** 编辑模式读完识别器后回调：用于恢复上次保存到本地的录像与标注。 */
  onRestoreProject?: (samples: ExampleMark[]) => Promise<void> | void;
}

export function useYoloSession(ctrl: YoloSessionControls) {
  const datasetId = ctrl.datasetId;
  const datasetMode = ctrl.editorMode === 'dataset';
  const initialRecordingsRef = useRef(ctrl.initialDatasetRecordings);
  const restoreDatasetRecordings = ctrl.restoreDatasetRecordings;
  useEffect(() => {
    initialRecordingsRef.current = ctrl.initialDatasetRecordings;
  }, [ctrl.initialDatasetRecordings]);
  const initialMarksRef = useRef(ctrl.initialDatasetMarks);
  useEffect(() => {
    initialMarksRef.current = ctrl.initialDatasetMarks;
  }, [ctrl.initialDatasetMarks]);
  // A partial save must be retryable after the recognizer has already been renamed/created.
  const savedLabelRef = useRef<string | null>(null);
  const {
    deviceId,
    open,
    editLabel,
    isEditMode,
    detectMode,
    detectionClasses,
    setDetectClasses,
    textPrompts,
    setTextPrompts,
    allMarks,
    setDataLoaded,
    onClose,
    sessionRef,
    previewIdRef,
    frameSeqRef,
    bufferRef,
    lastIndexRef,
    media,
    resetMarking,
    restoreDatasetMarks,
    setLabelOverride,
    setConf,
    setSearch,
    setRoi,
    setImgsz,
    setTile,
    setTileSize,
    setIou,
    setMarks,
    setRunning,
    setPreview,
    setSaving,
    setSnapshot,
    setFollowing,
    setPlaying,
    setCursorAt,
    setLocalError,
    setFrameNote,
    setModelNote,
    captureSnapshot,
    showFrame,
    resetRecordings,
    canSave,
    label,
    enabledMarks,
    conf,
    search,
    imgsz,
    tile,
    tileSize,
    roi,
    running,
    create,
    update,
    timelineTake,
    playbackFps,
    playbackRange,
    cursorRef,
    playing,
    following,
  } = ctrl;
  // 回放：按 ~8fps 逐帧走缓冲帧，播到底自动停；同时预取后面几帧。
  // 注意：预取只进缓存、不直接换画面，否则画面会抢在光标前面跳帧。
  useEffect(() => {
    if (!playing) {
      return;
    }
    const timer = window.setInterval(() => {
      const current = timelineTake;
      const total = current?.indices.length ?? 0;
      if (!current || total < 2) {
        setPlaying(false);
        return;
      }
      const next = cursorRef.current + 1;
      const end = Math.min(total - 1, playbackRange?.[1] ?? total - 1);
      if (next > end) {
        setPlaying(false);
        return;
      }
      setCursorAt(next);
      const absolute = current.indices[next];
      if (absolute === undefined) {
        return;
      }
      void showFrame(absolute, 'playback', current.recordingId);
      for (let ahead = next + 1; ahead <= Math.min(end, next + PREFETCH_AHEAD); ahead += 1) {
        const index = current.indices[ahead];
        if (index !== undefined) {
          void showFrame(index, 'prefetch', current.recordingId);
        }
      }
    }, 1000 / playbackFps);
    return () => window.clearInterval(timer);
  }, [cursorRef, playing, playbackFps, playbackRange, setCursorAt, setPlaying, showFrame, timelineTake]);
  // 实时跟随：持续取最新帧（拖动进度条或回放时自动暂停）。
  // 编辑模式同样允许跟随：老示例是归一化坐标，换到当前画面上继续框新示例是正常操作。
  useEffect(() => {
    if (!following) {
      return;
    }
    const timer = window.setInterval(() => {
      void (async () => {
        const token = sessionRef.current;
        try {
          const meta = await frameMeta(deviceId);
          if (token !== sessionRef.current) {
            return;
          }
          const indices = Array.isArray(meta?.indices) ? meta.indices : [];
          const latest = indices[indices.length - 1];
          if (!meta || !meta.count || latest === undefined) {
            return;
          }
          if (latest === lastIndexRef.current) {
            return;
          }
          const next = { indices: [...indices] };
          bufferRef.current = next;
          // 实时画面不推动录制时间轴，后台录制与当前浏览位置独立。
          await showFrame(latest, 'follow');
        } catch {
          // 跟随失败不弹错：下次轮询再试
        }
      })();
    }, 150);
    return () => window.clearInterval(timer);
  }, [bufferRef, following, deviceId, lastIndexRef, sessionRef, setCursorAt, showFrame]);
  const seekFrame = useCallback(
    (position: number): void => {
      const current = timelineTake?.indices ?? [];
      const total = current.length;
      if (total === 0) {
        return;
      }
      const next = Math.min(total - 1, Math.max(0, position));
      setCursorAt(next);
      setPlaying(false);
      setFollowing(false);
      setPreview(null);
      const absolute = current[next];
      if (absolute !== undefined) {
        void showFrame(absolute, 'seek', timelineTake?.recordingId);
      }
    },
    [setCursorAt, setFollowing, setPlaying, setPreview, showFrame, timelineTake],
  );
  const toggleDetection = (): void => {
    if (running) {
      setRunning(false);
      captureSnapshot(true);
    } else {
      setPlaying(false);
      setFollowing(false);
      setLocalError(null);
      setRunning(true);
    }
  };
  /** 时间轴拖动：实时检测中不停止，检测循环跟随新帧自动重跑。 */
  const handleSeek = useCallback(
    (position: number): void => {
      seekFrame(position);
    },
    [seekFrame],
  );
  const loadDetail = useCallback(async (): Promise<ExampleMark[] | null> => {
    if (!editLabel) {
      return [];
    }
    const token = sessionRef.current;
    try {
      const detail = await recognizerDetail(deviceId, editLabel);
      // 期间又点了新建/换了一个识别器：这份结果已经过期，别覆盖当前会话
      if (token !== sessionRef.current) {
        return [];
      }
      setLabelOverride(detail.label);
      setDetectClasses(detail.classes ?? null);
      setConf(detail.threshold);
      setRoi(detail.roi ?? null);
      setSearch(detail.search);
      setImgsz(detail.imgsz);
      setTile(detail.tile);
      setTileSize(detail.tileSize);
      const loaded = detail.examples.map((item, index) => ({
        id: `e${index}`,
        rect: item.rect,
        label: item.label,
        enabled: true,
        color: MARK_COLORS[index % MARK_COLORS.length] ?? '#4ade80',
        image: item.image,
        width: item.width || 1,
        height: item.height || 1,
      }));
      setTextPrompts(detail.textPrompts ?? []);
      setMarks(loaded);
      setPreview(null);
      // 用第一个示例的参考帧当背景，已有框才能对上位置；
      // 老识别器可能没存参考图（image 为空）——这时退到当前画面，保证还能继续框新示例
      const first = detail.examples[0];
      bufferRef.current = null;
      setCursorAt(0);
      lastIndexRef.current = null;
      if (first && first.image) {
        setSnapshot({ url: first.image, width: first.width || 1, height: first.height || 1 });
      } else {
        setSnapshot(null);
        captureSnapshot();
      }
      setModelNote(null);
      setDataLoaded(true);
      return loaded;
    } catch (caught) {
      if (token === sessionRef.current) {
        setLocalError(messageOf(caught));
      }
      return null;
    }
  }, [
    bufferRef,
    captureSnapshot,
    deviceId,
    editLabel,
    lastIndexRef,
    sessionRef,
    setConf,
    setCursorAt,
    setImgsz,
    setLabelOverride,
    setLocalError,
    setMarks,
    setTextPrompts,
    setDataLoaded,
    setDetectClasses,
    setModelNote,
    setPreview,
    setRoi,
    setSearch,
    setSnapshot,
    setTile,
    setTileSize,
  ]);
  const loadHistory = useCallback(async (): Promise<void> => {
    const token = sessionRef.current;
    setPreview(null);
    frameSeqRef.current += 1;
    previewIdRef.current = crypto.randomUUID();
    try {
      const meta = await frameMeta(deviceId);
      if (token !== sessionRef.current) {
        return;
      }
      if (!meta || !meta.count) {
        bufferRef.current = null;
        captureSnapshot();
        return;
      }
      const indices = Array.isArray(meta.indices) ? meta.indices : [];
      const latest = indices[indices.length - 1];
      if (latest === undefined) {
        bufferRef.current = null;
        captureSnapshot();
        return;
      }
      const next = { indices: [...indices] };
      bufferRef.current = next;
      setCursorAt(indices.length - 1);
      lastIndexRef.current = latest;
      await showFrame(latest, 'history');
      // 取最新若干帧当画面，并顺手预热最近几帧（拖动/回放基本不用等）
      for (let back = 1; back <= 8; back += 1) {
        const position = indices.length - 1 - back;
        const index = indices[position];
        if (position < 0 || index === undefined) {
          break;
        }
        void showFrame(index, 'prefetch');
      }
    } catch {
      // 老引擎没有 meta：退回单帧快照
      if (token === sessionRef.current) {
        captureSnapshot();
      }
    }
  }, [
    bufferRef,
    captureSnapshot,
    deviceId,
    frameSeqRef,
    lastIndexRef,
    previewIdRef,
    sessionRef,
    setCursorAt,
    setPreview,
    showFrame,
  ]);
  // 每次打开都是一次全新的会话：上一个识别器的示例框/阈值/快照绝不能带进来。
  // 关闭时组件并没有卸载（`open=false` 只返回 null），状态会一直留着。
  const resetSession = useCallback((): void => {
    if (datasetMode && restoreDatasetRecordings) {
      const takes = initialRecordingsRef.current ?? [];
      restoreDatasetRecordings(takes, takes[0]?.id ?? null);
    } else resetRecordings();
    savedLabelRef.current = null;
    setDataLoaded(!isEditMode);
    sessionRef.current += 1;
    frameSeqRef.current += 1;
    resetMarking();
    previewIdRef.current = crypto.randomUUID();
    // 数据集重开时保留样本/标注标记：模板样本不能被当成训练标注恢复。
    if (datasetMode && restoreDatasetMarks) restoreDatasetMarks(cloneDatasetMarks(initialMarksRef.current ?? []));
    else setMarks(datasetMode ? cloneDatasetMarks(initialMarksRef.current ?? []) : []);
    setTextPrompts([]);
    setLabelOverride(null);
    setDetectClasses(null);
    setConf(0.3);
    setSearch('region');
    setIou(0.45);
    setImgsz(640);
    setTile(false);
    setTileSize(640);
    setRunning(false);
    setPreview(null);
    bufferRef.current = null;
    lastIndexRef.current = null;
    media.clear();
    setFollowing(false);
    setPlaying(false);
    setCursorAt(0);
    setSnapshot(null);
    setLocalError(null);
    setFrameNote(null);
    setModelNote(null);
  }, [
    datasetMode,
    bufferRef,
    frameSeqRef,
    lastIndexRef,
    media,
    previewIdRef,
    resetMarking,
    restoreDatasetMarks,
    resetRecordings,
    restoreDatasetRecordings,
    isEditMode,
    sessionRef,
    setConf,
    setCursorAt,
    setFollowing,
    setFrameNote,
    setImgsz,
    setIou,
    setLabelOverride,
    setLocalError,
    setMarks,
    setTextPrompts,
    setDataLoaded,
    setDetectClasses,
    setModelNote,
    setPlaying,
    setPreview,
    setRunning,
    setSearch,
    setSnapshot,
    setTile,
    setTileSize,
  ]);
  // Callback changes / Fast Refresh must not discard an already initialized session.
  const initializedSessionRef = useRef<string | null>(null);
  // 延后一拍再取帧：避免在 effect 里同步 setState（也让首帧先渲染出来）
  useEffect(() => {
    if (!open) {
      initializedSessionRef.current = null;
      return;
    }
    const identity = JSON.stringify([
      datasetMode,
      datasetId,
      datasetMode ? ctrl.mediaSessionId : deviceId,
      isEditMode,
      ctrl.editLabel,
    ]);
    if (initializedSessionRef.current === identity) return;
    // 先清空上一个会话，再按模式装载（新建=取帧 / 编辑=读示例）
    const timer = window.setTimeout(() => {
      initializedSessionRef.current = identity;
      resetSession();
      if (datasetMode) {
        const first = initialMarksRef.current?.[0];
        if (first?.image)
          setSnapshot({
            url: first.image,
            width: first.width,
            height: first.height,
            recordingId: first.recordingId,
            frameIndex: first.frameIndex,
            imageSourceId: first.imageSourceId,
          });
        else {
          const take = initialRecordingsRef.current?.[0];
          const index = take?.indices[0];
          if (take && index !== undefined) void showFrame(index, 'history', take.recordingId);
          else if (deviceId) void loadHistory();
        }
      } else if (isEditMode) {
        void loadDetail();
      } else if (deviceId) {
        void loadHistory();
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [
    open,
    datasetId,
    datasetMode,
    ctrl.mediaSessionId,
    deviceId,
    isEditMode,
    ctrl.editLabel,
    resetSession,
    loadDetail,
    loadHistory,
    setSnapshot,
    showFrame,
  ]);
  const submit = async (): Promise<void> => {
    if (!canSave) {
      return;
    }
    setSaving(true);
    try {
      if (datasetMode) {
        if (!ctrl.onSaveDataset) return;
        await ctrl.onSaveDataset(allMarks, ctrl.datasetRecordings);
        return;
      }
      const prompts = validTextPrompts(textPrompts);
      const spec = {
        type: 'yolo',
        textPrompts: prompts,
        // 一个参考集合保留一个识别器身份，训练标注有独立归属。
        examples: enabledMarks.map((item) => ({
          rect: item.rect,
          label: item.label,
          image: item.image,
        })),
        // fixed（训练模型）：类别固定在权重里，一个目标可以绑定一个或多个权重类别；
        // 引擎要求 yolo 识别器至少有示例或 classes，所以示例可以为空、classes 必须非空。
        classes: detectMode ? [...detectionClasses] : [],
        threshold: conf,
        search,
        imgsz,
        tile,
        tile_size: tileSize,
        tile_overlap: 0.2,
        // 显式传 null = 清除 ROI（引擎收到 null 会删掉旧值，不会残留局部搜索区域）
        roi,
      };
      const hasReferences = enabledMarks.length > 0 || prompts.length > 0 || detectMode;
      const currentLabel = savedLabelRef.current ?? editLabel;
      const ok =
        !hasReferences && !currentLabel
          ? true
          : currentLabel
            ? await update(deviceId, currentLabel, spec, label.trim())
            : await create(deviceId, label.trim(), spec);
      if (!ok) return;
      if (hasReferences || currentLabel) savedLabelRef.current = label.trim();
      if (ok) {
        setMarks([]);
        setPreview(null);
        setLabelOverride(null);
        setRunning(false);
        onClose();
      }
    } catch (error) {
      setLocalError(`保存失败：${messageOf(error)}（当前样本与标注已保留，可重试）`);
    } finally {
      setSaving(false);
    }
  };

  return {
    toggleDetection,
    handleSeek,
    loadHistory,
    submit,
  };
}
