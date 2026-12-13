/**
 * 视觉模型连线：预热、AI 对话标注、YOLOE 逐帧批量，以及"能不能跑"的门禁。
 *
 * 从 use-yolo-dialog 抽出；只吃帧/标注的稳定引用与 assist 子系统提供的回调。
 */
import { useEffect } from 'react';

import { assistAnnotate, type YoloPreviewDet } from '@/lib/rpc';
import type { YoloTextPrompt } from '@/lib/rpc/recognizers';
import { useSessionStore } from '@/stores/session.store';
import { chatVisionFrame } from '@/lib/ai/vision-annotation';

import { useYoloAssistWarmup } from './use-yolo-assist-warmup';
import { getYoloeActionStatus } from './yoloe-action-status';
import type { ReviewFrame } from './annotation-project';
import type { useYoloFrames } from './use-yolo-frames';
import type { useYoloMarking } from './use-yolo-marking';
import { assistExamples, templateExampleMarks } from './assist-examples';
import type { RecordingTake } from '@/lib/recording-take';
import type { Snapshot } from './types';
import { useVisionAnnotation } from './use-vision-annotation';
import { useVisionBatch, type VisionBatchFrameResult } from './use-vision-batch';

type MarkingApi = ReturnType<typeof useYoloMarking>;
type FrameApi = ReturnType<typeof useYoloFrames>;

export interface YoloDialogVisionInput {
  datasetMode: boolean;
  open: boolean;
  deviceId: string;
  visionPanelOpen: boolean;
  visionEngine: 'vision' | 'yoloe';
  visionConcurrency: number;
  selectedAssistModel: string;
  marking: MarkingApi;
  prompts: readonly YoloTextPrompt[];
  markLabel: string;
  snapshot: Snapshot | null;
  taking: RecordingTake | null;
  running: boolean;
  recording: boolean;
  playing: boolean;
  assistBusy: boolean;
  saving: boolean;
  autoNext: boolean;
  autoNextRef: { current: boolean };
  frameSeqRef: { current: number };
  setFollowing: (following: boolean) => void;
  setPlaying: (playing: boolean) => void;
  setSnapshot: (snapshot: Snapshot | null) => void;
  setLocalError: (message: string | null) => void;
  getFrame: FrameApi['getFrame'];
  currentDetectionsFor: (target: Snapshot) => readonly YoloPreviewDet[];
  publishReviewFrame: (frame: ReviewFrame) => void;
  adoptVisionFrame: (frame: ReviewFrame) => void;
  conf: number;
  iou: number;
  imgsz: number;
  tile: boolean;
  tileSize: number;
}

export function useYoloDialogVision(input: YoloDialogVisionInput) {
  const {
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
  } = input;

  // 本地 YOLOE 模型预热（加载中/失败状态）：见 use-yolo-assist-warmup.ts。
  // 顺带把示例配置建好，点「实时检测」时第一帧不用再等 worker 重建视觉向量。
  const { assistWarming, assistWarmError, assistWarmReady } = useYoloAssistWarmup({
    active: datasetMode && visionEngine === 'yoloe',
    model: selectedAssistModel,
    examples: templateExampleMarks(marking.marks),
    prompts,
  });
  // 预热时已经把示例图传给引擎落盘缓存了：之后检测/批量只传框，别再每次传几十 MB 图片。
  const markRefsClean = marking.markRefsClean;
  useEffect(() => {
    if (assistWarmReady) markRefsClean();
  }, [assistWarmReady, markRefsClean]);
  // AI 面板打开时才需要实时帧（并接受它的 30fps 更新）；关着时用 undefined，不订阅高频帧。
  const liveFrame = useSessionStore((state) => (visionPanelOpen ? state.frames[deviceId] : undefined));
  const visionClasses = [
    ...new Set(
      [
        ...marking.marks.map((mark) => mark.label.trim()),
        ...prompts.map((prompt) => prompt.label.trim()),
        markLabel.trim(),
      ].filter(Boolean),
    ),
  ];
  /** 视觉模型：每帧独立请求，不带跨帧对话历史。 */
  const annotateVisionFrame = async (
    frame: Snapshot,
    task: string,
    signal: AbortSignal,
  ): Promise<VisionBatchFrameResult> => {
    const result = await chatVisionFrame({
      image: frame.url,
      width: frame.width,
      height: frame.height,
      classes: visionClasses,
      instruction: task,
      history: [],
      currentDetections: [...currentDetectionsFor(frame)],
      signal,
    });
    return {
      detections: result.detections,
      needsClarification: result.needsClarification,
      reply: result.reply,
    };
  };
  /** 本地 YOLOE：单个 worker 串行推理，快、免费、不出网。 */
  const annotateLocalFrame = async (
    frame: Snapshot,
    _task: string,
    signal: AbortSignal,
  ): Promise<VisionBatchFrameResult> => {
    if (!selectedAssistModel) throw new Error('请先在模型管理中导入 YOLOE 辅助标注模型');
    const targetId = crypto.randomUUID();
    const result = await assistAnnotate({
      assistModel: selectedAssistModel,
      targetImage: frame.url,
      targetId,
      // 每类只留少量示例，且示例图只在变化时传一次：整份示例（几十个）每帧重传会让批量标注慢到秒级。
      examples: assistExamples(marking.enabledMarks, marking.refsDirtyRef.current),
      textPrompts: prompts,
      conf,
      iou,
      imgsz,
      tile,
      tileSize,
    });
    if (signal.aborted) throw new DOMException('AI 标注已取消', 'AbortError');
    if (result.targetId !== targetId) throw new Error('辅助标注引擎未返回匹配的目标帧，请更新引擎');
    if (result.width !== frame.width || result.height !== frame.height) {
      throw new Error(`录像帧 ${frame.frameIndex ?? ''} 标注尺寸不匹配`);
    }
    // 参考图已由引擎落盘：同一批标注的后续帧只传框。
    marking.markRefsClean();
    return { detections: result.dets };
  };
  const visionEngineActive: 'vision' | 'yoloe' =
    visionEngine === 'yoloe' && selectedAssistModel ? 'yoloe' : 'vision';
  const vision = useVisionAnnotation({
    deviceId,
    open,
    snapshot,
    liveFrame,
    classes: visionClasses,
    blocked: !datasetMode || running || recording || playing || assistBusy || saving,
    freeze: (target) => {
      frameSeqRef.current += 1;
      setFollowing(false);
      setPlaying(false);
      setSnapshot(target);
    },
    publish: publishReviewFrame,
    onError: setLocalError,
    getCurrentDetections: currentDetectionsFor,
  });
  const visionBatch = useVisionBatch({
    // 本地 YOLOE 引擎只有一个 worker，多开只会排队。
    concurrency: visionEngineActive === 'yoloe' ? 1 : visionConcurrency,
    loadFrame: async (index) => {
      const recordingId = taking?.recordingId;
      if (!recordingId) return null;
      if (snapshot?.recordingId === recordingId && snapshot.frameIndex === index) return snapshot;
      const frame = await getFrame(index, recordingId);
      return frame
        ? { url: frame.url, width: frame.width, height: frame.height, recordingId, frameIndex: frame.index }
        : null;
    },
    annotateFrame: visionEngineActive === 'yoloe' ? annotateLocalFrame : annotateVisionFrame,
    // 勾了「自动下一个」= 连续标完整段，结果直接采纳；没勾 = 一次只标一帧，
    // 结果先进候选区等人工确认，不偷偷改数据集。
    onFrame: (item) => (autoNextRef.current ? adoptVisionFrame(item) : publishReviewFrame(item)),
    adopts: autoNext,
    onMessage: vision.appendMessage,
  });
  // 真正能当模板的框：样本优先（某类别样本全关掉就不再参与），纯标注类别才退回标注。
  const templateCount = templateExampleMarks(marking.marks).length;
  const { detectReason, annotateReason } = getYoloeActionStatus({
    model: selectedAssistModel,
    warming: assistWarming,
    error: assistWarmError,
    recording,
    hasFrame: Boolean(snapshot?.url),
    hasTemplates: templateCount > 0 || prompts.length > 0,
    hasRecordingFrames: Boolean(taking?.indices.length),
  });
  const annotationCanRun = datasetMode && !annotateReason;
  const canDetectFrame = datasetMode && !detectReason;

  return {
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
  };
}
