/**
 * YOLO 识别器弹窗的组合 hook：把帧/录制、模型、标注、会话四块拼起来，
 * 对外仍返回原来那个扁平对象（`YoloRecognizerDialog` / `YoloDialogStage` / `YoloDialogFooter` 不改）。
 *
 * - 帧缓存：`use-yolo-frames.ts`
 * - 模型/组件：`use-yolo-model.ts`
 * - 示例框/ROI/检测：`use-yolo-marking.ts`
 * - 回放/历史装载/重置/保存：`use-yolo-session.ts`
 * - 本地标注项目（保存/打开/恢复）：`use-yolo-project.ts`
 * - 本地 YOLOE 模型预热状态：`use-yolo-assist-warmup.ts`
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { RecordingTake } from '@/features/device/yolo/YoloMediaPanels';
import { recordingFrameAt, type YoloPreviewDet } from '@/lib/rpc';
import { messageOf } from '@/lib/errors';
import { useYoloFrames } from '@/features/device/yolo/dialog/use-yolo-frames';
import { useYoloMarking } from '@/features/device/yolo/dialog/use-yolo-marking';
import { useYoloModel } from '@/features/device/yolo/dialog/use-yolo-model';
import { useYoloProject } from '@/features/device/yolo/dialog/use-yolo-project';
import { useYoloDialogSaveState } from '@/features/device/yolo/dialog/use-yolo-dialog-save-state';
import { useYoloDialogVision } from '@/features/device/yolo/dialog/use-yolo-dialog-vision';
import { useYoloDialogAssist } from '@/features/device/yolo/dialog/use-yolo-dialog-assist';
import { useYoloSession } from '@/features/device/yolo/dialog/use-yolo-session';
import { useYoloRecording } from '@/features/device/yolo/useYoloRecording';
import { graphForDevice, useGraphStore } from '@/stores/graph.store';
import { useSessionStore } from '@/stores/session.store';
import type { NormRect } from '@/types';
import type { ExampleMark } from './types';
import type { YoloTextPrompt } from '@/lib/rpc/recognizers';
import { validTextPrompts } from './reference-data';
import { useRecordingDeduplicate } from './use-recording-deduplicate';
import { matchesAnnotationFrame } from './frame-identity';
import { clampConcurrency } from './use-vision-batch';
import { loadVisionBatchPrefs, saveVisionBatchPrefs } from './vision-batch-prefs';
import { cursorAfterFrameDeletion } from './frame-deletion';
import { datasetMarks, type DatasetEditorOptions } from './editor-mode';

export function useYoloDialog({
  deviceId,
  open,
  editLabel: editLabelProp,
  onClose,
  standalone = false,
  editorMode = 'recognizer',
  datasetId,
  mediaSessionId,
  initialDatasetMarks,
  initialDatasetRecordings,
  onSaveDataset,
  onDatasetMarksChange,
}: DatasetEditorOptions & {
  deviceId: string;
  open: boolean;
  editLabel: string | null;
  onClose: () => void;
  standalone?: boolean;
}) {
  const datasetMode = editorMode === 'dataset';
  const editLabel = datasetMode ? null : editLabelProp;
  const isEditMode = Boolean(editLabel);
  const graph = useGraphStore((state) => graphForDevice(state, deviceId));
  const create = useSessionStore((state) => state.createYoloRecognizer);
  const update = useSessionStore((state) => state.updateYoloRecognizer);
  // 实时画面是 30fps 的高频状态：这里只订阅“几乎不变”的字段。
  // 帧率（state.frames[id].fps）每帧都不同，绝不能在这里订阅 —— 录制时由
  // useYoloRecording 按需读取、由时间轴头部的叶子组件自己显示，避免整树 30fps 重渲染。
  const hasLiveFrame = useSessionStore((state) => Boolean(state.frames[deviceId]?.imageUrl));
  const [labelOverride, setLabelOverride] = useState<string | null>(null);
  // 「当前标注类别」：新画的框用它（空 = 回退识别器名）；每个框之后还能单独改
  const [markLabel, setMarkLabel] = useState('');
  const [textPrompts, setTextPrompts] = useState<YoloTextPrompt[]>([]);
  const prompts = validTextPrompts(textPrompts);
  // 自动采纳：实时检测/回放时把检测结果自动变成标注框
  const [autoAdopt, setAutoAdopt] = useState(false);
  const purpose = datasetMode ? 'annotate' : 'detect';
  const [assistModel, setAssistModel] = useState('');
  const [playbackRange, setPlaybackRange] = useState<readonly [number, number] | null>(null);
  const [playbackRecordingId, setPlaybackRecordingId] = useState<string | null>(null);
  // 「自动下一个」只有一份状态：视觉模型和本地 YOLOE 的批量标注共用。
  // 默认关闭：一次只标当前帧，用户显式勾选后才标到末帧。
  const [autoNext, setAutoNextState] = useState(false);
  const autoNextRef = useRef(false);
  const setAutoNext = (next: boolean): void => {
    autoNextRef.current = next;
    setAutoNextState(next);
  };
  /** 编辑模式读完识别器后恢复本地录像与标注（由 useYoloSession 调用）。 */
  const restoreProjectRef = useRef<(samples: ExampleMark[]) => Promise<void>>(async () => {});
  const onRestoreProject = useCallback(
    (samples: ExampleMark[]): Promise<void> => restoreProjectRef.current(samples),
    [],
  );
  const [conf, setConf] = useState(0.3);
  const [search, setSearch] = useState<'region' | 'full'>('region');
  const [roi, setRoi] = useState<NormRect | null>(null);
  const [iou, setIou] = useState(0.45);
  const [imgsz, setImgsz] = useState<number>(640);
  const [tile, setTile] = useState(false);
  const [tileSize, setTileSize] = useState<number>(640);
  const [running, setRunning] = useState(false);
  const [detectionSource, setDetectionSource] = useState<'live' | 'video'>('live');
  const [preview, setPreview] = useState<{
    dets: YoloPreviewDet[];
    ms: number;
    inferMs: number;
    queueMs: number;
    wallMs: number;
    device: string;
    width: number;
    height: number;
  } | null>(null);
  const takingRef = useRef<RecordingTake | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [frameNote, setFrameNote] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dataLoaded, setDataLoaded] = useState(false);
  const previewIdRef = useRef<string>('preview');
  const sessionRef = useRef(0);
  const existingLabels = new Set(graph?.recognizers.map((item) => item.label) ?? []);
  // 新建时的默认名用中性名，不再用 ai_1 / 工作流名 这种自动名：
  // 识别器名同时就是默认类别名，自动名会一路带到类别、素材、训练数据里。
  let suggestedLabel = '目标';
  for (let suffix = 2; existingLabels.has(suggestedLabel); suffix += 1) {
    suggestedLabel = `目标_${suffix}`;
  }
  // worker 用什么设备推理：CPU 组件在这行直接标出来，否则用户只会看到"检测 10s"
  const previewDevice = preview
    ? preview.device === 'cuda'
      ? 'GPU'
      : preview.device === 'cpu'
        ? 'CPU'
        : String(preview.device ?? '').toUpperCase()
    : '';
  const {
    snapshot,
    setSnapshot,
    cursor,
    setCursorAt,
    cursorRef,
    playing,
    setPlaying,
    following,
    setFollowing,
    playbackFps,
    setPlaybackFps,
    frameSeqRef,
    lastIndexRef,
    bufferRef,
    media,
    captureSnapshot,
    showFrame,
    getFrame,
  } = useYoloFrames({
    deviceId,
    mediaSessionId,
    open,
    editLabel,
    sessionRef,
    previewIdRef,
    takingRef,
    setPreview,
    setFrameNote,
  });
  const {
    takes,
    activeTakeId,
    recording,
    recordSeconds,
    sampleEvery,
    setSampleEvery,
    liveTake,
    taking,
    toggleRecording,
    selectTake,
    removeTake,
    dropFrames: dropRecordedFrames,
    resetRecordings,
    restoreTakes,
  } = useYoloRecording({
    deviceId,
    mediaSessionId,
    // 帧率按需读取，不订阅：这个值每帧都在变，订阅会让编辑器 30fps 重渲染。
    getFrameFps: () => useSessionStore.getState().frames[deviceId]?.fps,
    setFrameNote,
    setCursorAt,
    setFollowing,
    setPlaying,
    setPreview,
    showFrame,
    takingRef,
  });

  // 画面按「可用区域」等比自适应（含黑边），框坐标相对这块画面算，始终对齐
  // 录制和检测均展示实时设备画面；只有录像审核使用冻结帧。
  const liveDetection = (running && detectionSource === 'live') || recording;
  // 实时帧订阅下沉到画面舞台（YoloVideoStage）：这里只订阅“分辨率键”，
  // 分辨率不变就不重渲染 —— 冻结画面模式更不会跟着 30fps 帧刷新整棵编辑器。
  const liveResolutionKey = useSessionStore((state) => {
    if (!liveDetection) return '';
    const live = state.frames[deviceId];
    return live ? `${live.resolution[0]}x${live.resolution[1]}` : '';
  });
  const [liveWidth, liveHeight] = liveResolutionKey
    ? liveResolutionKey.split('x').map((value) => Number(value) || 0)
    : [0, 0];
  const resW = liveDetection ? liveWidth || preview?.width || 1 : (snapshot?.width ?? 1);
  const resH = liveDetection ? liveHeight || preview?.height || 1 : (snapshot?.height ?? 1);
  // 舞台自己订阅实时帧；这里只给冻结画面（或实时帧尚未到达时的兜底）。
  const displayUrl = snapshot?.url;
  const displayW = liveDetection ? liveWidth || snapshot?.width || 1 : (snapshot?.width ?? 1);
  const displayH = liveDetection ? liveHeight || snapshot?.height || 1 : (snapshot?.height ?? 1);

  const model = useYoloModel({ open, setPreview });
  // 识别器名可以自由取：fixed 模式下一目标可绑多个模型类别，不再强制用第一个类别名。
  const label = (datasetMode ? '目标' : labelOverride) ?? suggestedLabel;
  // 辅助标注只认视觉提示模型：类型只读模型登记详情，不看文件名。
  const assistModels = (model.modelInfo?.models ?? []).filter(
    (name) => model.modelInfo?.details?.[name]?.modelType === 'prompt',
  );
  const selectedAssistModel = assistModels.includes(assistModel) ? assistModel : (assistModels[0] ?? '');
  const [classSelection, setClassSelection] = useState<{ model: unknown; classes: readonly string[] } | null>(
    null,
  );
  // 编辑已有识别器时读回的 spec.classes（带 label：上一个识别器的类别不能串到新打开的识别器）
  const [detailClasses, setDetailClasses] = useState<{ label: string; classes: readonly string[] } | null>(
    null,
  );
  const setDetectClasses = useCallback(
    (classes: readonly string[] | null): void => {
      setDetailClasses(classes && editLabel ? { label: editLabel, classes } : null);
    },
    [editLabel],
  );
  const currentModelClasses = model.modelDetail?.classes ?? [];
  const savedClasses =
    isEditMode && editLabel && detailClasses?.label === editLabel ? detailClasses.classes : null;
  const detectionClasses =
    classSelection && classSelection.model === model.modelDetail
      ? classSelection.classes
      : savedClasses && savedClasses.length > 0
        ? savedClasses.filter((name) => currentModelClasses.includes(name))
        : currentModelClasses;
  /** 并发/引擎记住上次的选择（本地偏好，失败退回默认值）。 */
  const [visionPrefs] = useState(loadVisionBatchPrefs);
  /** 批量标注/检测引擎：视觉模型（可并发）或本地 YOLOE（引擎单 worker）。 */
  const [visionEngine, setVisionEngineState] = useState<'vision' | 'yoloe'>(visionPrefs.engine);
  const marking = useYoloMarking({
    deviceId,
    mediaSessionId,
    open,
    label,
    detectMode: model.modelType === 'fixed' && purpose === 'detect',
    detectionClasses,
    // 模型训练里本地 YOLOE 的检测固定走辅助模型；识别器样本页签也走它，
    // 只有 fixed（训练模型）模式用固定类别。
    samplePreview: datasetMode ? visionEngine === 'yoloe' : model.modelType === 'prompt',
    // 只有数据标注的 YOLOE 走独立的 assist.annotate；AI 识别（含其 YOLOE 样本页签）仍走运行时通道。
    assistChannel: datasetMode && visionEngine === 'yoloe',
    // 模型训练里标注就是模板：检测时把启用的标注也当示例。
    previewIncludeAnnotations: datasetMode,
    // 模型训练里检测跟随当前帧：切帧/播放时持续出结果。
    detectFollowSnapshot: datasetMode,
    textPrompts,
    detectionSource,
    videoPlaybackFps: playbackFps,
    videoTake: taking,
    videoCursorRef: cursorRef,
    setVideoCursor: setCursorAt,
    setSnapshot,
    previewModel: selectedAssistModel,
    markLabel: markLabel.trim() || label,
    snapshot,
    running,
    setRunning,
    setRoi,
    setFrameNote,
    setPreview,
    setLocalError,
    previewIdRef,
    conf,
    iou,
    imgsz,
    tile,
    tileSize,
    roi,
    displayW,
    displayH,
    standalone,
  });

  const [visionPanelOpen, setVisionPanelOpen] = useState(false);
  /** 自动批量标注同时发起的请求数（1–16；遇 429 会自动降到更低）。 */
  const [visionConcurrency, setVisionConcurrencyState] = useState(visionPrefs.concurrency);
  const setVisionConcurrency = (value: number): void => {
    const next = clampConcurrency(value);
    setVisionConcurrencyState(next);
    saveVisionBatchPrefs({ concurrency: next, engine: visionEngine });
  };
  const setVisionEngine = (value: 'vision' | 'yoloe'): void => {
    setVisionEngineState(value);
    saveVisionBatchPrefs({ concurrency: visionConcurrency, engine: value });
  };
  const assist = useYoloDialogAssist({
    datasetMode,
    open,
    purpose,
    deviceId,
    mediaSessionId,
    selectedAssistModel,
    taking,
    recording,
    running,
    prompts,
    conf,
    iou,
    imgsz,
    tile,
    tileSize,
    preview,
    snapshot,
    autoAdopt,
    marking,
    autoNextRef,
    frameSeqRef,
    cursorRef,
    setPlaying,
    setFollowing,
    setCursorAt,
    setSnapshot,
    setLocalError,
    setFrameNote,
  });
  const {
    assistBusy,
    assistBatch,
    assistBatchRef,
    setAssistBatch,
    assistProgress,
    selectedMarkId,
    setSelectedMarkId,
    stageCandidates,
    stopAssist,
    adoptDets,
    candidateMarks,
    assistResult,
    assistCount,
    updateReviewMark,
    deleteReviewMark,
    renameReviewMark,
    currentDetectionsFor,
    publishReviewFrame,
    adoptVisionFrame,
    adoptAssist,
  } = assist;
  const runAssist = async (frames?: readonly number[]): Promise<void> => {
    if (vision.busy || visionBatch.busy) return;
    await assist.runAssist(frames);
  };

  const {
    vision,
    visionBatch,
    visionEngineActive,
    templateCount,
    annotationCanRun,
    canDetectFrame,
    detectReason,
    annotateReason,
    assistWarming,
    assistWarmError,
  } = useYoloDialogVision({
    datasetMode,
    open,
    deviceId,
    visionPanelOpen,
    visionEngine,
    visionConcurrency,
    selectedAssistModel,
    marking,
    prompts,
    markLabel,
    snapshot,
    taking,
    running,
    recording,
    playing,
    assistBusy,
    saving,
    autoNext,
    autoNextRef,
    frameSeqRef,
    setFollowing,
    setPlaying,
    setSnapshot,
    setLocalError,
    getFrame,
    currentDetectionsFor,
    publishReviewFrame,
    adoptVisionFrame,
    conf,
    iou,
    imgsz,
    tile,
    tileSize,
  });

  const copyMarksToNextFrame = async (): Promise<void> => {
    if (recording || running || playing || assistBusy) return;
    if (!taking) {
      setFrameNote('先录制或选择一段录像，再复制标注');
      return;
    }
    const next = Math.min(taking.indices.length - 1, cursor + 1);
    const index = taking.indices[next];
    if (next === cursor || index === undefined) {
      setFrameNote('已经是最后一帧，没有下一帧可复制');
      return;
    }
    const source = marking.marks.filter(
      (mark) => mark.sample === false && matchesAnnotationFrame(mark, snapshot) && mark.enabled,
    );
    if (!source.length) {
      setFrameNote('当前帧没有可复制的标注');
      return;
    }
    try {
      const frame = await recordingFrameAt(mediaSessionId ?? deviceId, taking.recordingId, index);
      const image = frame.jpeg.startsWith('data:') ? frame.jpeg : `data:image/jpeg;base64,${frame.jpeg}`;
      const added = marking.copyMarks(source, {
        imageUrl: image,
        width: frame.width,
        height: frame.height,
        recordingId: taking.recordingId,
        frameIndex: index,
      });
      setSnapshot({
        url: image,
        width: frame.width,
        height: frame.height,
        recordingId: taking.recordingId,
        frameIndex: index,
      });
      setCursorAt(next);
      setFrameNote(`已复制 ${added} 个标注到下一帧`);
    } catch (error) {
      setLocalError(messageOf(error));
    }
  };
  const { refsDirtyRef: annotationDirtyRef } = marking;

  const { detectMode, modelChecking, modelUnregistered, canSave, saveHint } =
    useYoloDialogSaveState({
      dataLoaded,
      assistBusy,
      visionBusy: vision.busy,
      visionBatchBusy: visionBatch.busy,
      saving,
      recording,
      running,
      datasetMode,
      modelType: model.modelType,
      modelInfo: model.modelInfo,
      modelRegistered: model.modelRegistered,
      detectionClasses,
      enabledSamples: marking.enabledSamples.length,
      promptCount: prompts.length,
      hasSaveDataset: Boolean(onSaveDataset),
      deviceId,
      label,
    });


  // 录制中时间轴跟着活 take 长；停止后切到正式 take
  const timelineTake = recording ? liveTake : taking;
  const timelineIndices = useMemo(() => timelineTake?.indices ?? [], [timelineTake?.indices]);
  // 时间轴/标注徽标在 YoloRecordingPanel 内部基于 media store 计算，不再在顶层 useMemo：
  // 缩略图到达只重渲染录制面板，不重渲染整棵编辑器。

  const session = useYoloSession({
    editorMode,
    datasetId,
    mediaSessionId,
    initialDatasetMarks,
    initialDatasetRecordings,
    restoreDatasetRecordings: restoreTakes,
    datasetRecordings: takes,
    onSaveDataset,
    deviceId,
    open,
    editLabel,
    isEditMode,
    detectMode: detectMode && purpose === 'detect',
    annotationMode: purpose === 'annotate',
    textPrompts,
    setTextPrompts,
    allMarks: marking.marks,
    setDataLoaded,
    onClose,
    sessionRef,
    previewIdRef,
    frameSeqRef,
    bufferRef,
    lastIndexRef,
    media,
    resetMarking: marking.resetMarking,
    restoreDatasetMarks: marking.restoreMarks,
    setLabelOverride,
    setConf,
    setSearch,
    setRoi,
    setImgsz,
    setTile,
    setTileSize,
    setIou,
    setMarks: marking.setMarks,
    setRunning,
    setPreview,
    setSaving,
    setSnapshot,
    setFollowing,
    setPlaying,
    setCursorAt,
    setLocalError,
    setFrameNote,
    setModelNote: model.setModelNote,
    captureSnapshot,
    showFrame,
    resetRecordings,
    canSave,
    label,
    detectionClasses,
    setDetectClasses,
    enabledMarks: marking.enabledSamples,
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
    playbackRange: playbackRecordingId === taking?.recordingId ? playbackRange : null,
    cursorRef,
    playing,
    following,
    onRestoreProject,
  });

  const project = useYoloProject({
    deviceId,
    isEditMode: false,
    editLabel: null,
    label,
    markLabel,
    recording,
    running,
    assistBusy: assistBusy || vision.busy || visionBatch.busy,
    takes,
    activeTakeId,
    marks: marking.marks,
    textPrompts,
    restoreTextPrompts: () => {},
    getSampleMarks: () => marking.marks.filter((mark) => mark.sample !== false),
    candidateCount: assistBatch.length,
    candidatesRef: assistBatchRef,
    sessionRef,
    takingRef,
    showFrame,
    restoreTakes,
    restoreMarks: (marks) => marking.restoreMarks(datasetMarks(marks)),
    stageCandidates,
    restoreLabel: setLabelOverride,
    restoreMarkLabel: setMarkLabel,
    clearSelection: () => setSelectedMarkId(null),
    clearPreview: () => setPreview(null),
    clearSnapshot: () => setSnapshot(null),
    setCursor: setCursorAt,
    setFollowing,
    setPlaying,
  });
  // 会话 effect 只拿到稳定的回调；这里每次渲染同步最新实现（赋值在 effect 里，不在渲染期）。
  useEffect(() => {
    restoreProjectRef.current = project.restoreProject;
  });
  const datasetChangeRef = useRef(onDatasetMarksChange);
  useEffect(() => {
    datasetChangeRef.current = onDatasetMarksChange;
  }, [onDatasetMarksChange]);
  const notifiedDatasetRef = useRef(datasetId);
  useEffect(() => {
    if (notifiedDatasetRef.current !== datasetId) {
      notifiedDatasetRef.current = datasetId;
      return;
    }
    if (datasetMode && open && dataLoaded && !recording)
      // 原样交给保存控制器：它只把训练标注写进快照，模板样本走单独字段。
      datasetChangeRef.current?.(marking.marks, takes);
  }, [datasetId, datasetMode, open, dataLoaded, marking.marks, takes, recording]);
  const submitWithProject = async (): Promise<void> => {
    if (!canSave) return;
    await session.submit();
  };

  const deletingFramesRef = useRef(false);
  const deleteFrames = async (frames: readonly number[]): Promise<void> => {
    if (recording || deletingFramesRef.current || frames.length === 0) return;
    const recordingId = taking?.recordingId;
    if (!recordingId) return;
    const removed = new Set(frames);
    const before = taking.indices;
    const previousCursor = cursorRef.current;
    deletingFramesRef.current = true;
    setPlaying(false);
    try {
      const remaining = await dropRecordedFrames(frames);
      // 删掉的帧上的标注框一起清掉，避免标注指向不存在的图片。
      marking.setMarks((current) =>
        current.filter(
          (mark) =>
            !(
              mark.recordingId === recordingId &&
              mark.frameIndex !== undefined &&
              removed.has(mark.frameIndex)
            ),
        ),
      );
      const candidates = assistBatchRef.current.filter(
        (item) => !(item.recordingId === recordingId && item.index !== undefined && removed.has(item.index)),
      );
      assistBatchRef.current = candidates;
      setAssistBatch(candidates);
      annotationDirtyRef.current = true;
      setPreview(null);
      setPlaying(false);
      setPlaybackRange(null);
      setFollowing(false);
      const nextCursor = cursorAfterFrameDeletion(before, remaining, previousCursor);
      setCursorAt(nextCursor);
      if (remaining.length > 0) {
        const nextFrame = remaining[nextCursor];
        // Retained current image is already displayed: do not fetch it or jump to frame 1.
        if (nextFrame !== undefined && removed.has(before[previousCursor]!)) {
          await showFrame(nextFrame, 'history', recordingId);
        }
      } else {
        setSnapshot(null);
      }
      setFrameNote(`已删除 ${frames.length} 帧`);
    } catch (error) {
      setLocalError(messageOf(error));
    } finally {
      deletingFramesRef.current = false;
    }
  };
  const deduplicate = useRecordingDeduplicate({
    deviceId: mediaSessionId ?? deviceId,
    recordingId: taking?.recordingId,
    blocked: recording || running || playing || assistBusy || vision.busy || visionBatch.busy || saving || project.projectBusy,
    remove: deleteFrames,
    note: setFrameNote,
    error: setLocalError,
  });
  // 帧被挤掉的提示是"瞬时信息"：几秒后自己消失，不占着底部永远不走了
  useEffect(() => {
    if (!frameNote) {
      return;
    }
    const timer = window.setTimeout(() => setFrameNote(null), 4000);
    return () => window.clearTimeout(timer);
  }, [frameNote]);

  // Esc 关闭（和项目里其它临时浮层一致）
  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !saving) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, saving, onClose]);

  return {
    liveDeviceAvailable: Boolean(deviceId),
    editorMode,
    datasetId,
    mediaSessionId,
    isEditMode,
    graph,
    labelOverride,
    setLabelOverride,
    label,
    markLabel,
    setMarkLabel,
    textPrompts,
    setTextPrompts,
    colorForClass: marking.colorForClass,
    sampleCapture: marking.sampleCapture,
    toggleSampleCapture: () => {
      if (running || recording || playing || assistBusy || !snapshot) return;
      setFollowing(false);
      marking.toggleSampleCapture();
    },
    setMarkClass: marking.setMarkLabel,
    adoptDets,
    adoptableCount: preview?.dets.length ?? 0,
    autoAdopt,
    setAutoAdopt,
    purpose,
    assistModels,
    selectedAssistModel,
    setAssistModel,
    assistBusy: assistBusy || vision.busy || visionBatch.busy,
    visionBusy: vision.busy || visionBatch.busy,
    visionCanRun: vision.canRun,
    runVision: vision.run,
    stopVision: (): void => {
      visionBatch.stop();
      vision.stop();
    },
    visionPanelOpen,
    setVisionPanelOpen,
    visionAutoNext: autoNext,
    setVisionAutoNext: setAutoNext,
    visionConcurrency,
    setVisionConcurrency,
    // 面板上的引擎选择用原始状态：即使还没导入 YOLOE 模型，也要能切过去看模板区。
    // 真正的推理引擎（visionEngineActive）仍然要求模型可用。
    visionEngine: visionEngine,
    setVisionEngine,
    visionYoloeAvailable: Boolean(selectedAssistModel),
    assistWarming,
    assistWarmError,
    visionFrameIndex: snapshot?.recordingId === taking?.recordingId ? snapshot?.frameIndex : undefined,
    visionHasNext: Boolean(
      snapshot?.recordingId === taking?.recordingId &&
      snapshot?.frameIndex !== undefined &&
      taking &&
      taking.indices.indexOf(snapshot.frameIndex) >= 0 &&
      taking.indices.indexOf(snapshot.frameIndex) < taking.indices.length - 1,
    ),
    adoptVision: (): void => {
      if (vision.busy || visionBatch.busy || running || recording || playing || !assistResult?.dets.length) return;
      const position =
        snapshot?.recordingId === taking?.recordingId && snapshot?.frameIndex !== undefined
          ? (taking?.indices.indexOf(snapshot.frameIndex) ?? -1)
          : -1;
      adoptAssist();
      if (autoNext && position >= 0 && taking && position + 1 < taking.indices.length) {
        setFollowing(false);
        session.handleSeek(position + 1);
      }
    },
    sendVision: (text: string): Promise<void> => {
      const trimmed = text.trim();
      const recordingId = taking?.recordingId;
      const frameIndex = snapshot?.recordingId === recordingId ? snapshot?.frameIndex : undefined;
      const position =
        recordingId && frameIndex !== undefined && taking ? taking.indices.indexOf(frameIndex) : -1;
      if (!trimmed) return Promise.resolve();
      // 自动下一个 = 从当前帧起批量并发标注到末帧；单帧/实时画面仍走人工对话。
      if (autoNext && recordingId && taking && position >= 0) {
        if (visionEngineActive === 'yoloe' && !marking.enabledMarks.length && !prompts.length) {
          setLocalError('先添加图片样本或文字样本作为识别参考');
          return Promise.resolve();
        }
        vision.noteTask(trimmed);
        vision.appendMessage({
          role: 'user',
          content: trimmed,
          ...(frameIndex !== undefined ? { frameIndex } : {}),
        });
        return visionBatch.start(taking.indices.slice(position), trimmed);
      }
      return vision.send(trimmed);
    },
    newVisionSession: (): void => {
      visionBatch.stop();
      // YOLOE 辅助批量的未采纳候选一并清空；已采纳的标注不受影响（采纳时已移出 assistBatch）。
      stopAssist();
      assistBatchRef.current = [];
      setAssistBatch([]);
      vision.newSession();
    },
    visionMessages: vision.messages,
    visionProgress: visionBatch.busy ? visionBatch.progress : vision.progress,
    visionGoal: vision.goal,
    visionAwaitingAnswer: vision.awaitingAnswer,
    visionError: visionBatch.error ?? vision.error,
    retryVision: (): Promise<void> => (visionBatch.failed.length > 0 ? visionBatch.retry() : vision.retry()),
    visionChoices: vision.choices,
    assistProgress: vision.busy || visionBatch.busy ? 'AI 标注中…' : assistProgress,
    assistAutoNext: autoNext,
    setAssistAutoNext: setAutoNext,
    assistCount,
    projectPath: project.projectPath,
    setProjectPath: project.setProjectPath,
    projectBusy: project.projectBusy,
    projectMessage: project.projectMessage,
    chooseProjectDirectory: project.chooseProjectDirectory,
    saveLocalProject: project.saveLocalProject,
    openLocalProject: project.openLocalProject,
    currentAssistCount: assistResult?.dets.length ?? 0,
    candidateMarks,
    selectedMarkId,
    setSelectedMarkId,
    updateReviewMark,
    deleteReviewMark,
    renameReviewMark,
    annotationCanRun,
    canDetectFrame,
    detectReason,
    annotateReason,
    assistResult,
    stopAssist,
    runAssist,
    copyMarksToNextFrame,
    playSelectedFrames: (frames: readonly number[]): void => {
      if (recording || running || assistBusy || !taking) return;
      const selected = new Set(frames);
      const positions = taking.indices.flatMap((frame, position) => (selected.has(frame) ? [position] : []));
      const start = positions[0];
      const end = positions.at(-1);
      if (start === undefined || end === undefined) return;
      setPlaybackRecordingId(taking.recordingId);
      setPlaybackRange([start, end]);
      session.handleSeek(start);
      setFollowing(false);
      setPlaying(true);
    },
    clearPlaybackRange: (): void => setPlaybackRange(null),
    adoptAssist,
    enabledMarks: marking.enabledMarks,
    enabledSamples: marking.enabledSamples,
    toggleSample: marking.toggleSample,
    marks: marking.marks,
    setMarks: marking.setMarks,
    conf,
    setConf,
    search,
    setSearch,
    roi,
    setRoi,
    iou,
    setIou,
    imgsz,
    setImgsz,
    tile,
    setTile,
    tileSize,
    setTileSize,
    running,
    inputMode: marking.inputMode,
    preview,
    snapshot,
    localError,
    clearLocalError: (): void => setLocalError(null),
    frameNote,
    media,
    cursor,
    playing,
    following,
    playbackFps,
    setPlaybackFps,
    takes,
    activeTakeId,
    recording,
    recordSeconds,
    sampleEvery,
    setSampleEvery,
    liveTake,
    taking,
    timelineIndices,
    selectAnnotation: (id: string): void => {
      const mark = marking.marks.find((item) => item.id === id);
      if (!mark) return;
      setSelectedMarkId(id);
      // 从列表点选要把画面切回框选模式，选中框才会显示可编辑的选中样式
      if (marking.inputMode === 'control') marking.switchInputMode('mark');
      // 只有属于当前录像的帧才跳时间轴；帧号相同但来自别的录像时不能误跳。
      const sameTake = !mark.recordingId || mark.recordingId === taking?.recordingId;
      const frameIndex = mark.frameIndex ?? media.indexForImage(mark.image);
      const position =
        frameIndex === null || frameIndex === undefined || !sameTake
          ? -1
          : timelineIndices.indexOf(frameIndex);
      if (position >= 0) {
        session.handleSeek(position);
        return;
      }
      // 截图、其他录像或重新加载后没有帧号的标注：直接把它所在的整张原图放到大画面。
      if (!mark.image) return;
      setPlaying(false);
      setFollowing(false);
      setPreview(null);
      setSnapshot({
        url: mark.image,
        imageSourceId: mark.imageSourceId,
        width: mark.width,
        height: mark.height,
        ...(mark.recordingId !== undefined ? { recordingId: mark.recordingId } : {}),
        ...(frameIndex === null || frameIndex === undefined ? {} : { frameIndex }),
      });
    },
    deleteFrames,
    deduplicateBusy: deduplicate.busy,
    deduplicateFrames: deduplicate.run,
    previewDevice,
    deviceChip: model.deviceChip,
    headerStatus: model.headerStatus,
    ready: model.ready,
    checkingComponent: model.checkingComponent,
    canSave,
    saveHint,
    resW,
    resH,
    displayUrl,
    fitBox: marking.fitBox,
    dragging: marking.dragging,
    frameAreaRef: marking.frameAreaRef,
    boxRef: marking.boxRef,
    refsDirtyRef: marking.refsDirtyRef,
    detectPending: marking.detectPending,
    status: model.status,
    installing: model.installing,
    loading: model.loading,
    progress: model.progress,
    stage: model.stage,
    install: model.install,
    error: model.error,
    refresh: model.refresh,
    runtimeError: model.runtimeError,
    modelInfo: model.modelInfo,
    modelType: model.modelType,
    modelRegistered: model.modelRegistered,
    modelDetail: model.modelDetail,
    loadModelInfo: model.loadModelInfo,
    modelUnavailable: model.modelUnavailable,
    modelBusy: model.modelBusy,
    modelNote: model.modelNote,
    saving,
    setPlaying,
    setFollowing,
    setPreview,
    toggleRecording,
    selectTake,
    removeTake,
    detectionSource,
    changeDetectionSource: (source: 'live' | 'video'): void => {
      setRunning(false);
      setPlaying(false);
      setFollowing(false);
      setPreview(null);
      if (source === 'video' && !snapshot?.url) captureSnapshot(true);
      setDetectionSource(source);
    },
    detectionClasses,
    setDetectionClasses: (classes: readonly string[]): void => {
      setClassSelection({ model: model.modelDetail, classes });
      setPreview(null);
    },
    videoDetectionAvailable: Boolean(snapshot?.url || hasLiveFrame) && !recording,
    /** 模型训练里对当前这一帧跑一次模板检测（不轮询实时画面）。 */
    detectCurrentFrame: (): void => {
      if (!snapshot?.url || recording) {
        setLocalError('当前没有可检测的画面');
        return;
      }
      if (!selectedAssistModel) {
        setLocalError('请先导入 YOLOE 辅助标注模型，再检测当前帧');
        return;
      }
      if (!marking.enabledMarks.length && !prompts.length) {
        setLocalError('先框选模板或标注，再检测当前帧');
        return;
      }
      setRunning(false);
      setPreview(null);
      setLocalError(null);
      setPlaying(false);
      setFollowing(false);
      setDetectionSource('video');
      setRunning(true);
    },
    /** 模型训练里的实时检测：对当前帧持续检测，切帧/播放时自动跟上。 */
    toggleFrameDetection: (): void => {
      if (running) {
        setRunning(false);
        return;
      }
      if (detectReason) {
        setLocalError(detectReason);
        return;
      }
      if (!snapshot?.url || recording) {
        setLocalError('当前没有可检测的画面');
        return;
      }
      if (!selectedAssistModel) {
        setLocalError('请先导入 YOLOE 辅助标注模型，再实时检测');
        return;
      }
      if (!templateCount && !prompts.length) {
        setLocalError('先在样本里启用至少一个类别，再实时检测');
        return;
      }
      setPreview(null);
      setLocalError(null);
      setPlaying(false);
      setFollowing(false);
      // 每次开始都先带上示例图：引擎可能刚重启 / 换了模型，参考图缓存不一定还在。
      marking.markRefsDirty();
      // 数据集里只检测选中的录制帧：画面和推理都用这一帧，绝不切到设备实时画面。
      setDetectionSource('video');
      setRunning(true);
    },
    toggleDetection: (): void => {
      if (running) {
        setRunning(false);
        if (detectionSource === 'live') captureSnapshot(true);
        return;
      }
      if (modelChecking) {
        setLocalError('正在读取模型，请稍候');
        return;
      }
      if (modelUnregistered) {
        setLocalError('模型未登记，请先在模型管理里检查并登记');
        return;
      }
      if (detectionSource === 'video' && (!snapshot?.url || recording)) {
        setLocalError('当前没有可检测的画面');
        return;
      }
      if (model.modelType === 'fixed' && detectionClasses.length === 0) {
        setLocalError('至少选择一个检测类别');
        return;
      }
      setPlaying(false);
      setFollowing(false);
      setPreview(null);
      setLocalError(null);
      setRunning(true);
    },
    switchInputMode: marking.switchInputMode,
    switchModel: model.switchModel,
    addModel: model.addModel,
    installFromFile: model.installFromFile,
    submit: submitWithProject,
    handleSeek: (position: number): void => {
      session.handleSeek(position);
    },
    loadHistory: session.loadHistory,
    captureSnapshot,
    importDatasetImage: (image: { url: string; width: number; height: number }): void => {
      if (!datasetMode || recording || running || playing || assistBusy) return;
      setFollowing(false);
      setPreview(null);
      setSnapshot(image);
      setSelectedMarkId(null);
    },
    liveFrameMode: liveDetection,
    removeMark: marking.removeMark,
    toggleMark: marking.toggleMark,
    startRoi: marking.startRoi,
    onPointerDown: marking.onPointerDown,
    onPointerMove: marking.onPointerMove,
    onPointerUp: (event: Parameters<typeof marking.onPointerUp>[0]): void => {
      const id = marking.onPointerUp(event);
      if (id) {
        // 「框选样本」模式画出来的框是 YOLOE 模板；其余情况数据集里是训练标注、识别器里是样本。
        const sample = marking.sampleCapture || !datasetMode;
        marking.setMarks((marks) =>
          marks.map((mark) => (mark.id === id ? { ...mark, sample } : mark)),
        );
        setSelectedMarkId(id);
      }
    },
  };
}

export type YoloDialogModel = ReturnType<typeof useYoloDialog>;
