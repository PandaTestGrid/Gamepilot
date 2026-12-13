/** YOLO 识别器弹窗的共享类型与常量（从 YoloRecognizerDialog.tsx 拆出）。 */
import type { YoloPreviewDet } from '@/lib/rpc';
import type { NormRect } from '@/types';

export type FrameSource = 'seek' | 'playback' | 'follow' | 'history' | 'prefetch';

export interface ExampleMark {
  /** Stable source identity for saved images, independent of equal pixel content. */
  readonly imageSourceId?: string;
  /** Exact persisted recording source, when this mark was drawn or adopted from video. */
  readonly recordingId?: string;
  readonly frameIndex?: number;
  readonly id: string;
  readonly rect: NormRect;
  readonly label: string;
  readonly enabled: boolean;
  readonly color: string;
  /** 框这个示例时的冻结帧（data URL）：每个示例各自保留，换画面也不影响 */
  readonly image: string;
  /** 参考帧宽高（缩略图按它等比裁剪，避免拉变形） */
  readonly width: number;
  readonly height: number;
  /**
   * 未设置/true = 识别器样本（会存进识别器，被工作流自动化使用）；
   * false = 只作为录像标注（训练数据集），不写进识别器。
   */
  readonly sample?: boolean;
}

/** 目前归到「样本」的框：显式 sample !== false。 */
export function isSampleMark(mark: { readonly sample?: boolean }): boolean {
  return mark.sample !== false;
}

/** 只作为录像标注（训练数据）的框。 */
export function isLabelMark(mark: { readonly sample?: boolean }): boolean {
  return mark.sample === false;
}

export interface CachedFrame {
  readonly url: string;
  /** 引擎实际返回的帧号（可能是 nearest 给的相邻帧） */
  readonly index: number;
  readonly width: number;
  readonly height: number;
}

export interface Snapshot {
  readonly imageSourceId?: string;
  /** Present only for a frame fetched from a persisted recording. */
  readonly recordingId?: string;
  readonly frameIndex?: number;
  readonly url: string;
  readonly width: number;
  readonly height: number;
}

export interface YoloPreviewResult {
  dets: YoloPreviewDet[];
  ms: number;
  inferMs: number;
  queueMs: number;
  wallMs: number;
  device: string;
  width: number;
  height: number;
}

export const MARK_COLORS = ['#4ade80', '#60a5fa', '#fbbf24', '#f472b6', '#a78bfa', '#22d3ee'];
/** 示例区最多缓存多少个缩略图对应的参考帧（data URL 比较占内存） */
export const FRAME_CACHE_LIMIT = 120;
/** 回放时顺手预取后面几帧，拖动时不用等 */
export const PREFETCH_AHEAD = 6;
