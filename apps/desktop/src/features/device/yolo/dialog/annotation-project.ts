import type { RecordingTake } from '@/features/device/yolo/YoloMediaPanels';
import type { ExampleMark } from './types';
import type { YoloPreviewDet } from '@/lib/rpc';
import type { YoloTextPrompt } from '@/lib/rpc/recognizers';

export interface ReviewFrame {
  imageSourceId?: string;
  targetId: string;
  recordingId?: string;
  index?: number;
  image: string;
  width: number;
  height: number;
  dets: YoloPreviewDet[];
}
export interface AnnotationProjectState {
  takes: RecordingTake[];
  activeTakeId: string | null;
  marks: ExampleMark[];
  candidates: ReviewFrame[];
  label: string;
  markLabel: string;
  textPrompts?: YoloTextPrompt[];
}
type PackedMark = Omit<ExampleMark, 'image'> & { image: number };
interface PackedProjectBase {
  images: string[];
  takes: RecordingTake[];
  activeTakeId: string | null;
  candidates: (Omit<ReviewFrame, 'image'> & { image: number })[];
  label: string;
  markLabel: string;
}
interface LegacyPackedProject extends PackedProjectBase {
  version: 1;
  marks: PackedMark[];
}
interface PackedProject extends PackedProjectBase {
  version: 2;
  samples: PackedMark[];
  annotations: PackedMark[];
  textPrompts: YoloTextPrompt[];
}
export function packAnnotationProject(state: AnnotationProjectState): PackedProject {
  const images: string[] = [];
  const positions = new Map<string, number>();
  const imageId = (image: string): number => {
    const known = positions.get(image);
    if (known !== undefined) return known;
    const index = images.length;
    images.push(image);
    positions.set(image, index);
    return index;
  };
  return {
    version: 2,
    images,
    takes: state.takes,
    activeTakeId: state.activeTakeId,
    // 本地项目只保存草稿参考与标注分区，不触发训练或识别器样本发布。
    samples: state.marks
      .filter((mark) => mark.sample !== false)
      .map((mark) => ({ ...mark, sample: true, image: imageId(mark.image) })),
    annotations: state.marks
      .filter((mark) => mark.sample === false)
      .map((mark) => ({ ...mark, sample: false, image: imageId(mark.image) })),
    textPrompts: (state.textPrompts ?? []).map(({ label, text }) => ({ label, text })),
    candidates: state.candidates.map((frame) => ({ ...frame, image: imageId(frame.image) })),
    label: state.label,
    markLabel: state.markLabel,
  };
}
export function unpackAnnotationProject(value: unknown, ids: Record<string, string>): AnnotationProjectState {
  const fail = (): never => {
    throw new Error('本地标注项目格式不正确');
  };
  if (!value || typeof value !== 'object') return fail();
  const p = value as Partial<PackedProjectBase> & {
    version?: number;
    marks?: LegacyPackedProject['marks'];
    samples?: PackedMark[];
    annotations?: PackedMark[];
    textPrompts?: YoloTextPrompt[];
  };
  if (
    (p.version !== 1 && p.version !== 2) ||
    !Array.isArray(p.images) ||
    !Array.isArray(p.takes) ||
    !Array.isArray(p.candidates) ||
    typeof p.label !== 'string' ||
    typeof p.markLabel !== 'string'
  )
    return fail();
  let packedMarks: PackedMark[];
  let textPrompts: YoloTextPrompt[] = [];
  if (p.version === 1) {
    if (!Array.isArray(p.marks)) return fail();
    // 历史 sample 未设置即为样本；不根据 recordingId 猜测用途。
    packedMarks = p.marks;
  } else {
    if (
      'marks' in p ||
      !Array.isArray(p.samples) ||
      !Array.isArray(p.annotations) ||
      !Array.isArray(p.textPrompts) ||
      !p.samples.every((mark) => mark && mark.sample === true) ||
      !p.annotations.every((mark) => mark && mark.sample === false)
    )
      return fail();
    packedMarks = [...p.samples, ...p.annotations];
    textPrompts = p.textPrompts.map((prompt) => {
      if (!prompt || typeof prompt.label !== 'string' || typeof prompt.text !== 'string') return fail();
      return { label: prompt.label, text: prompt.text };
    });
  }
  const image = (id: number): string => {
    const result = p.images![id];
    if (!Number.isInteger(id) || typeof result !== 'string' || !result.startsWith('data:image/'))
      return fail();
    return result;
  };
  const recordingId = (id: string): string => ids[id] ?? fail();
  const dimension = (value: number): boolean => Number.isFinite(value) && value > 0;
  const takes = p.takes.map((take) => {
    if (
      !take ||
      typeof take.id !== 'string' ||
      typeof take.label !== 'string' ||
      !Array.isArray(take.indices) ||
      !take.indices.every((n) => Number.isSafeInteger(n) && n >= 0)
    )
      return fail();
    return { ...take, recordingId: recordingId(take.recordingId) };
  });
  const markIds = new Set<string>();
  const marks = packedMarks.map((mark) => {
    if (
      !mark ||
      typeof mark.id !== 'string' ||
      markIds.has(mark.id) ||
      (mark.sample !== undefined && typeof mark.sample !== 'boolean') ||
      typeof mark.label !== 'string' ||
      typeof mark.color !== 'string' ||
      typeof mark.enabled !== 'boolean' ||
      !Array.isArray(mark.rect) ||
      mark.rect.length !== 4 ||
      !mark.rect.every((n) => Number.isFinite(n) && n >= 0 && n <= 1) ||
      mark.rect[0] + mark.rect[2] > 1.00001 ||
      mark.rect[1] + mark.rect[3] > 1.00001 ||
      !dimension(mark.width) ||
      !dimension(mark.height)
    )
      return fail();
    markIds.add(mark.id);
    return {
      ...mark,
      image: image(mark.image),
      ...(mark.recordingId ? { recordingId: recordingId(mark.recordingId) } : {}),
    };
  });
  const candidates = p.candidates.map((frame) => {
    if (
      !frame ||
      typeof frame.targetId !== 'string' ||
      ((frame.recordingId !== undefined || frame.index !== undefined) &&
        (typeof frame.recordingId !== 'string' || !Number.isSafeInteger(frame.index) || frame.index! < 0)) ||
      !dimension(frame.width) ||
      !dimension(frame.height) ||
      !Array.isArray(frame.dets) ||
      !frame.dets.every(
        (det) =>
          det &&
          typeof det.class === 'string' &&
          Number.isFinite(det.conf) &&
          Array.isArray(det.bbox) &&
          det.bbox.length === 4 &&
          det.bbox.every(Number.isFinite),
      )
    )
      return fail();
    return {
      ...frame,
      ...(frame.recordingId !== undefined ? { recordingId: recordingId(frame.recordingId) } : {}),
      image: image(frame.image),
    };
  });
  return {
    takes,
    marks,
    textPrompts,
    candidates,
    label: p.label,
    markLabel: p.markLabel,
    activeTakeId: takes.some((take) => take.id === p.activeTakeId) ? p.activeTakeId! : (takes[0]?.id ?? null),
  };
}
