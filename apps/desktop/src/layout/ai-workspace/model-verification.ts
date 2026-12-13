/**
 * 训练模型的「跑一遍看效果」：把模型在数据集图片上的预测框和标注框对比。
 *
 * 纯逻辑（无 RPC / 无 React），方便单测：IoU、贪心匹配、汇总 precision/recall/平均置信度。
 */
import type { DatasetBox, YoloPreviewDet } from '@/lib/rpc';

/** 命中判定阈值：同一张图、同一类别、IoU ≥ 0.5 才算预测对了。 */
export const MATCH_IOU = 0.5;

export type Rect = readonly [number, number, number, number];

/** 归一化 [x, y, w, h] 的 IoU。 */
export function rectIou(a: Rect, b: Rect): number {
  const ax2 = a[0] + a[2];
  const ay2 = a[1] + a[3];
  const bx2 = b[0] + b[2];
  const by2 = b[1] + b[3];
  const interW = Math.min(ax2, bx2) - Math.max(a[0], b[0]);
  const interH = Math.min(ay2, by2) - Math.max(a[1], b[1]);
  if (interW <= 0 || interH <= 0) {
    return 0;
  }
  const inter = interW * interH;
  const union = a[2] * a[3] + b[2] * b[3] - inter;
  return union > 0 ? inter / union : 0;
}

/** 把检测框的像素 bbox 压成归一化 rect（模型输出是像素坐标）。 */
export function detRect(det: YoloPreviewDet, width: number, height: number): Rect {
  const w = width > 0 ? width : 1;
  const h = height > 0 ? height : 1;
  const [x1, y1, x2, y2] = det.bbox;
  return [x1 / w, y1 / h, Math.max(0, (x2 - x1) / w), Math.max(0, (y2 - y1) / h)];
}

export interface VerifyHit {
  readonly detIndex: number;
  readonly gtIndex: number;
  readonly iou: number;
}

/**
 * 贪心匹配：预测框按置信度从高到低，每个标注框最多被命中一次。
 * 返回命中的配对、漏检的标注下标、误检（没有对应标注）的预测下标。
 */
export function matchDetections(
  groundTruth: readonly DatasetBox[],
  dets: readonly YoloPreviewDet[],
  width: number,
  height: number,
): {
  readonly hits: readonly VerifyHit[];
  readonly missed: readonly number[];
  readonly falsePositives: readonly number[];
} {
  const used = new Set<number>();
  const hits: VerifyHit[] = [];
  const order = dets
    .map((det, index) => ({ det, index }))
    .sort((left, right) => right.det.conf - left.det.conf);
  const falsePositives: number[] = [];
  for (const { det, index } of order) {
    const rect = detRect(det, width, height);
    let bestIndex = -1;
    let bestIou = 0;
    groundTruth.forEach((gt, gtIndex) => {
      if (used.has(gtIndex) || gt.label !== det.class) {
        return;
      }
      const value = rectIou(rect, gt.rect);
      if (value >= MATCH_IOU && value > bestIou) {
        bestIou = value;
        bestIndex = gtIndex;
      }
    });
    if (bestIndex >= 0) {
      used.add(bestIndex);
      hits.push({ detIndex: index, gtIndex: bestIndex, iou: bestIou });
    } else {
      falsePositives.push(index);
    }
  }
  const missed = groundTruth.map((_, index) => index).filter((index) => !used.has(index));
  return { hits, missed, falsePositives };
}

export interface VerifySummary {
  readonly images: number;
  readonly groundTruth: number;
  readonly predictions: number;
  readonly matched: number;
  /** 命中 / 预测：模型报出来的框有多少是对的 */
  readonly precision: number;
  /** 命中 / 标注：标注的框有多少被找到了 */
  readonly recall: number;
  readonly meanConfidence: number;
}

export function summarize(
  rows: ReadonlyArray<{
    readonly groundTruth: readonly DatasetBox[];
    readonly dets: readonly YoloPreviewDet[];
    readonly hits: readonly VerifyHit[];
  }>,
): VerifySummary {
  let groundTruth = 0;
  let predictions = 0;
  let matched = 0;
  let confidence = 0;
  for (const row of rows) {
    groundTruth += row.groundTruth.length;
    predictions += row.dets.length;
    matched += row.hits.length;
    for (const det of row.dets) {
      confidence += det.conf;
    }
  }
  return {
    images: rows.length,
    groundTruth,
    predictions,
    matched,
    precision: predictions > 0 ? matched / predictions : 0,
    recall: groundTruth > 0 ? matched / groundTruth : 0,
    meanConfidence: predictions > 0 ? confidence / predictions : 0,
  };
}

export interface VerifyRow {
  readonly id: string;
  readonly image: string;
  readonly width: number;
  readonly height: number;
  readonly groundTruth: readonly DatasetBox[];
  readonly dets: readonly YoloPreviewDet[];
  readonly hits: readonly VerifyHit[];
  readonly missed: readonly number[];
  readonly falsePositives: readonly number[];
}

/** 用一份「图片 + 标注 + 预测」拼出可展示的一行（含匹配结果）。 */
export function buildRow(
  sample: {
    readonly id: string;
    readonly image: string;
    readonly width: number;
    readonly height: number;
    readonly groundTruth: readonly DatasetBox[];
  },
  dets: readonly YoloPreviewDet[],
): VerifyRow {
  const { hits, missed, falsePositives } = matchDetections(
    sample.groundTruth,
    dets,
    sample.width,
    sample.height,
  );
  return { ...sample, dets, hits, missed, falsePositives };
}
