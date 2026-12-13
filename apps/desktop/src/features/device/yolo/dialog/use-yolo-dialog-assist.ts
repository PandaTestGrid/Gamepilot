/**
 * YOLOE 辅助标注子系统：候选批次（跑批 / 采纳 / 编辑）、自动采纳，以及候选覆盖层。
 *
 * 从 use-yolo-dialog 里抽出。它只依赖帧/标注的稳定引用，不持有编排状态；
 * 视觉对话的连线仍留在 use-yolo-dialog。
 */
import { useEffect, useRef, useState } from 'react';

import { assistAnnotate, recordingFrameAt, type YoloPreviewDet } from '@/lib/rpc';
import type { YoloTextPrompt } from '@/lib/rpc/recognizers';
import { messageOf } from '@/lib/errors';
import type { RecordingTake } from '@/lib/recording-take';

import { assistExamples, templateExampleMarks } from './assist-examples';
import { createCandidateIdentity } from './candidate-identity';
import { matchesAnnotationFrame } from './frame-identity';
import type { ReviewFrame } from './annotation-project';
import type { useYoloMarking } from './use-yolo-marking';
import type { Snapshot } from './types';
import type { NormRect } from '@/types';

type MarkingApi = ReturnType<typeof useYoloMarking>;

export interface YoloDialogAssistInput {
  datasetMode: boolean;
  open: boolean;
  purpose: 'annotate' | 'detect';
  deviceId: string;
  mediaSessionId?: string;
  selectedAssistModel: string;
  taking: RecordingTake | null;
  recording: boolean;
  running: boolean;
  prompts: readonly YoloTextPrompt[];
  conf: number;
  iou: number;
  imgsz: number;
  tile: boolean;
  tileSize: number;
  preview: { dets: YoloPreviewDet[] } | null;
  snapshot: Snapshot | null;
  autoAdopt: boolean;
  marking: MarkingApi;
  autoNextRef: { current: boolean };
  frameSeqRef: { current: number };
  cursorRef: { current: number };
  setPlaying: (playing: boolean) => void;
  setFollowing: (following: boolean) => void;
  setCursorAt: (cursor: number) => void;
  setSnapshot: (snapshot: Snapshot | null) => void;
  setLocalError: (message: string | null) => void;
  setFrameNote: (note: string | null) => void;
}

export function useYoloDialogAssist(input: YoloDialogAssistInput) {
  const {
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
  } = input;

  const [assistBusy, setAssistBusy] = useState(false);
  const [assistBatch, setAssistBatch] = useState<ReviewFrame[]>([]);
  const [selectedMarkId, setSelectedMarkId] = useState<string | null>(null);
  const [assistProgress, setAssistProgress] = useState('');
  const assistBatchRef = useRef<typeof assistBatch>([]);
  const restoreReviewRef = useRef<typeof assistBatch | null>(null);
  // Completion is separate from pending review: adopting a frame must not make
  // the next Start silently process that same frame again.
  const assistCompleted = useRef(new Set<number>());
  const assistEpoch = useRef(0);
  const assistActive = useRef(false);

  const takeIdentity = taking ? `${taking.id}:${taking.recordingId}` : '';
  useEffect(() => {
    const epoch = ++assistEpoch.current;
    assistActive.current = false;
    const restored = restoreReviewRef.current;
    restoreReviewRef.current = null;
    assistBatchRef.current = restored ?? [];
    assistCompleted.current = new Set(
      (restored ?? []).flatMap((item) =>
        item.recordingId === taking?.recordingId && item.index !== undefined ? [item.index] : [],
      ),
    );
    const timer = window.setTimeout(() => {
      if (epoch !== assistEpoch.current) return;
      // A fast AI response may publish before this deferred reset executes.
      setAssistBatch(assistBatchRef.current);
      setAssistProgress('');
      setAssistBusy(false);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      assistEpoch.current += 1;
      assistActive.current = false;
    };
  }, [takeIdentity, taking?.recordingId, selectedAssistModel, deviceId, open, purpose, recording]);
  const stopAssist = (): void => {
    assistEpoch.current += 1;
    assistActive.current = false;
    setAssistBusy(false);
    // Keep completed frames available for review/adoption. An in-flight result
    // carries the previous epoch and cannot append after this stop.
  };

  /** 该帧已有候选（审核批次优先，其次已保存的训练标注），作为「完整替换集」的起点。 */
  const currentDetectionsFor = (target: Snapshot): readonly YoloPreviewDet[] =>
    assistBatchRef.current.find((item) =>
      matchesAnnotationFrame({ ...item, frameIndex: item.index }, target),
    )?.dets ??
    marking.marks
      .filter((mark) => mark.enabled && mark.sample === false && matchesAnnotationFrame(mark, target))
      .map((mark) => ({
        class: mark.label,
        conf: 1,
        bbox: [
          mark.rect[0] * target.width,
          mark.rect[1] * target.height,
          (mark.rect[0] + mark.rect[2]) * target.width,
          (mark.rect[1] + mark.rect[3]) * target.height,
        ] as [number, number, number, number],
      }));
  /** 自动批量：结果直接采纳为训练标注（人工单帧仍走候选审核）。 */
  const adoptVisionFrame = (item: ReviewFrame): void => {
    marking.adoptFrames(
      [
        {
          dets: item.dets,
          frame: {
            imageUrl: item.image,
            width: item.width,
            height: item.height,
            ...(item.recordingId !== undefined ? { recordingId: item.recordingId } : {}),
            ...(item.index !== undefined ? { frameIndex: item.index } : {}),
          },
        },
      ],
      { max: Number.POSITIVE_INFINITY },
    );
  };

  /** 把一帧结果放进候选区（等人工确认），同一帧重复标注只保留最新结果。 */
  const publishReviewFrame = (target: ReviewFrame): void => {
    const next = assistBatchRef.current.filter(
      (item) =>
        !matchesAnnotationFrame(
          { ...item, frameIndex: item.index },
          {
            url: target.image,
            width: target.width,
            height: target.height,
            recordingId: target.recordingId,
            frameIndex: target.index,
          },
        ),
    );
    next.push(target);
    assistBatchRef.current = next;
    setAssistBatch(next);
    if (!target.dets.length) setFrameNote('未发现所选类别的目标');
  };

  // Candidate overlays are only valid on their exact recorded source frame.
  const assistResult =
    assistBatch.find((item) => matchesAnnotationFrame({ ...item, frameIndex: item.index }, snapshot)) ?? null;
  const assistCount = assistBatch.reduce((count, item) => count + item.dets.length, 0);
  const [candidateIdentity] = useState(createCandidateIdentity);
  const candidateMarks = (assistResult?.dets ?? []).map((det) => ({
    id: `candidate:${assistResult!.targetId}:${candidateIdentity.id(det)}`,
    rect: [
      det.bbox[0] / assistResult!.width,
      det.bbox[1] / assistResult!.height,
      (det.bbox[2] - det.bbox[0]) / assistResult!.width,
      (det.bbox[3] - det.bbox[1]) / assistResult!.height,
    ] as NormRect,
    label: det.class,
    color: marking.colorForClass(det.class),
    enabled: true,
    pending: true,
  }));
  const editCandidate = (id: string, update: (det: YoloPreviewDet) => YoloPreviewDet | null): boolean => {
    if (!assistResult || assistBusy || running || recording) return false;
    const index = candidateMarks.findIndex((mark) => mark.id === id);
    if (index < 0) return false;
    const next = assistBatchRef.current.map((item) =>
      item.targetId !== assistResult.targetId
        ? item
        : {
            ...item,
            dets: item.dets.flatMap((det, position) => {
              const result = position === index ? update(det) : det;
              if (result && result !== det) candidateIdentity.preserve(det, result);
              return result ? [result] : [];
            }),
          },
    );
    assistBatchRef.current = next;
    setAssistBatch(next);
    return true;
  };
  const updateReviewMark = (id: string, rect: readonly [number, number, number, number]): void => {
    if (assistBusy || running || recording) return;
    if (
      editCandidate(id, (det) => ({
        ...det,
        bbox: [
          rect[0] * assistResult!.width,
          rect[1] * assistResult!.height,
          (rect[0] + rect[2]) * assistResult!.width,
          (rect[1] + rect[3]) * assistResult!.height,
        ],
      }))
    )
      return;
    annotationDirtyRef.current = true;
    marking.setMarks((current) =>
      current.map((mark) => (mark.id === id ? { ...mark, rect: [...rect] as NormRect } : mark)),
    );
  };
  const deleteReviewMark = (id: string): void => {
    if (assistBusy || running || recording) return;
    if (!editCandidate(id, () => null)) marking.removeMark(id);
    setSelectedMarkId(null);
  };
  const renameReviewMark = (id: string, label: string): void => {
    if (!label.trim() || assistBusy || running || recording) return;
    if (!editCandidate(id, (det) => ({ ...det, class: label.trim() })))
      marking.setMarkLabel(id, label.trim());
  };

  const stageCandidates = (frames: ReviewFrame[]): void => {
    restoreReviewRef.current = frames;
    assistBatchRef.current = frames;
    setAssistBatch(frames);
  };

  const runAssist = async (selectedFrames?: readonly number[]): Promise<void> => {
    if (!datasetMode) return;
    if (assistActive.current || running) return;
    if (!selectedAssistModel) {
      setLocalError('请先在模型管理中导入 YOLOE 辅助标注模型');
      return;
    }
    if (!taking || recording || !taking.indices.length) {
      setLocalError('请先结束录制，再选择要标注的录像');
      return;
    }
    const active = templateExampleMarks(marking.marks);
    if (!active.length && !prompts.length) {
      setLocalError('先在样本里启用至少一个类别，再开始标注');
      return;
    }
    // 每批开始先带上示例图：引擎可能刚重启 / 换过模型，缓存里不一定还有参考图。
    marking.markRefsDirty();
    const token = ++assistEpoch.current;
    const indices = [...taking.indices];
    const recordingId = taking.recordingId;
    const selected = selectedFrames ? new Set(selectedFrames) : null;
    const requestedPosition = selected ? 0 : Math.min(Math.max(0, cursorRef.current), indices.length - 1);
    // 一次标注一帧：从未处理的最近一帧开始（勾选「自动下一个」才继续往末帧走）。
    const startPosition = indices.findIndex(
      (index, position) =>
        position >= requestedPosition &&
        (!selected || selected.has(index)) &&
        !assistCompleted.current.has(index),
    );
    if (startPosition < 0) {
      setLocalError('从当前帧到录像结尾已完成标注，请选择尚未处理的帧');
      return;
    }
    // 每类只留少量示例，示例图只在变化时传一次：整份示例每帧重传会有几十 MB。
    let examples = assistExamples(active, marking.refsDirtyRef.current);
    const batch = [...assistBatchRef.current];
    assistActive.current = true;
    setPlaying(false);
    setFollowing(false);
    setAssistBusy(true);
    setAssistBatch(batch);
    setAssistProgress(`帧 ${startPosition + 1} / ${indices.length}`);
    setLocalError(null);
    try {
      for (let position = startPosition; position < indices.length; position += 1) {
        const index = indices[position]!;
        if ((selected && !selected.has(index)) || assistCompleted.current.has(index)) continue;
        if (token !== assistEpoch.current) return;
        // Never consult the live buffer or use nearest/fallback images.
        const target = await recordingFrameAt(mediaSessionId ?? deviceId, recordingId, index);
        if (token !== assistEpoch.current) return;
        if (target.index !== index) throw new Error(`录像帧不匹配：请求 ${index}，返回 ${target.index}`);
        if (!target.jpeg || target.width <= 0 || target.height <= 0)
          throw new Error(`录像帧 ${index} 无有效图像`);
        const image = target.jpeg.startsWith('data:') ? target.jpeg : `data:image/jpeg;base64,${target.jpeg}`;
        // Invalidate any older seek/follow request before publishing the frame.
        // The preview and its boxes must always refer to the visible source.
        frameSeqRef.current += 1;
        setPlaying(false);
        setFollowing(false);
        setCursorAt(position);
        setSnapshot({
          url: image,
          width: target.width,
          height: target.height,
          recordingId,
          frameIndex: index,
        });
        setAssistProgress(`帧 ${position + 1} / ${indices.length}`);
        const targetId = crypto.randomUUID();
        const result = await assistAnnotate({
          assistModel: selectedAssistModel,
          targetImage: image,
          targetId,
          examples,
          textPrompts: prompts,
          conf,
          iou,
          imgsz,
          tile,
          tileSize,
        });
        if (token !== assistEpoch.current) return;
        if (result.targetId !== targetId) throw new Error('辅助标注引擎未返回匹配的目标帧，请更新引擎');
        if (result.width !== target.width || result.height !== target.height)
          throw new Error(`录像帧 ${index} 标注尺寸不匹配`);
        assistCompleted.current.add(index);
        // 示例图引擎已落盘：后续帧只传框，别再每帧重传图片。
        examples = assistExamples(active, false);
        marking.markRefsClean();
        if (autoNextRef.current) {
          // 勾了「自动下一个」= 连续标完整段：结果直接写进标注，不用再逐帧点采纳。
          marking.adoptFrames(
            [
              {
                dets: result.dets,
                frame: {
                  imageUrl: image,
                  width: target.width,
                  height: target.height,
                  recordingId,
                  frameIndex: index,
                },
              },
            ],
            { max: Number.POSITIVE_INFINITY },
          );
        } else {
          // 没勾 = 一次只标一帧，结果先进候选区，人工确认后才写进数据集。
          batch.push({
            targetId,
            recordingId,
            index,
            image,
            width: target.width,
            height: target.height,
            dets: result.dets,
          });
          assistBatchRef.current = [...batch];
          setAssistBatch([...batch]);
        }
        // Yield a render before reading the next video frame so completed boxes
        // are visible instead of all results appearing only at the very end.
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
        if (token !== assistEpoch.current || !autoNextRef.current) break;
      }
    } catch (error) {
      if (token === assistEpoch.current) {
        setLocalError(messageOf(error));
      }
    } finally {
      if (token === assistEpoch.current) {
        assistActive.current = false;
        setAssistBusy(false);
      }
    }
  };

  const annotationDirtyRef = marking.refsDirtyRef;
  const adoptAssist = (all = false): void => {
    if (assistActive.current || assistBusy || !assistBatch.length) return;
    // adoptDets uses functional setMarks: each frame appends to the preceding
    // frame's result rather than replacing it with a stale closure.
    const confirmed = assistBatchRef.current.filter(
      (item) => all || item.targetId === assistResult?.targetId,
    );
    if (!confirmed.length) return;
    marking.adoptFrames(
      confirmed.map((item) => ({
        dets: item.dets,
        frame: {
          imageUrl: item.image,
          width: item.width,
          height: item.height,
          ...(item.recordingId !== undefined ? { recordingId: item.recordingId } : {}),
          ...(item.index !== undefined ? { frameIndex: item.index } : {}),
        },
      })),
      { max: Number.POSITIVE_INFINITY },
    );
    annotationDirtyRef.current = true;
    const confirmedIds = new Set(confirmed.map((item) => item.targetId));
    const remaining = assistBatchRef.current.filter((item) => !confirmedIds.has(item.targetId));
    assistBatchRef.current = remaining;
    setAssistBatch(remaining);
    setSelectedMarkId(null);
  };
  useEffect(
    () => () => {
      assistEpoch.current += 1;
    },
    [],
  );

  // 手动采纳：把当前 preview 的检测框变成标注（自动去重，返回新增数）
  const adoptDets = (): number => {
    if (!datasetMode || !preview || !snapshot) {
      return 0;
    }
    return marking.adoptDets(preview.dets, {
      imageUrl: snapshot.url,
      width: snapshot.width,
      height: snapshot.height,
      imageSourceId: snapshot.imageSourceId,
      recordingId: snapshot.recordingId,
      frameIndex: snapshot.frameIndex,
    });
  };

  const adoptPreviewDets = marking.adoptDets;
  // 自动采纳：running 时每次 preview 更新，把 conf≥阈值 的框按取整 rect 去重后追加（每帧≤50）
  useEffect(() => {
    if (!datasetMode || !autoAdopt || !running || !preview || !snapshot) {
      return;
    }
    const timer = window.setTimeout(() => {
      adoptPreviewDets(
        preview.dets,
        {
          imageUrl: snapshot.url,
          width: snapshot.width,
          height: snapshot.height,
          imageSourceId: snapshot.imageSourceId,
          recordingId: snapshot.recordingId,
          frameIndex: snapshot.frameIndex,
        },
        { minConf: conf, max: 50, rounded: true },
      );
    }, 0);
    return () => window.clearTimeout(timer);
  }, [datasetMode, autoAdopt, running, preview, snapshot, conf, adoptPreviewDets]);

  return {
    assistBusy,
    assistBatch,
    setAssistBatch,
    assistBatchRef,
    assistProgress,
    selectedMarkId,
    setSelectedMarkId,
    stageCandidates,
    stopAssist,
    runAssist,
    adoptAssist,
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
  };
}
