/** 分类器报告的纯函数：百分比、混淆矩阵取数 / 最易混淆排序、切分与窗口文案。 */
import type { ClassifierReport, ClassifierSplit } from '@/lib/rpc';

/** 0..1 → `98.1%`；null / 非有限数 → `—`（support 为 0 的类别没有准确率）。 */
export function formatPercent(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : '—';
}

/** 矩阵取值：缺行 / 缺列 / 非有限数 / 负数一律按 0（报告来自引擎，但不信任形状）。 */
export function cellCount(matrix: ClassifierReport['confusion']['matrix'], row: number, col: number): number {
  const value = matrix[row]?.[col];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

export function rowTotal(matrix: ClassifierReport['confusion']['matrix'], row: number, size: number): number {
  let total = 0;
  for (let col = 0; col < size; col += 1) total += cellCount(matrix, row, col);
  return total;
}

export interface Confusion {
  readonly row: number;
  readonly col: number;
  readonly count: number;
  /** 占该真实类别样本的比例 */
  readonly rate: number;
}

/** 非对角线、计数 > 0 的混淆，按计数降序（并列按占比、行、列），取前 `limit` 个。 */
export function worstConfusions(confusion: ClassifierReport['confusion'], limit = 3): Confusion[] {
  const size = confusion.labels.length;
  const found: Confusion[] = [];
  for (let row = 0; row < size; row += 1) {
    const total = rowTotal(confusion.matrix, row, size);
    for (let col = 0; col < size; col += 1) {
      const count = cellCount(confusion.matrix, row, col);
      if (row !== col && count > 0) found.push({ row, col, count, rate: total > 0 ? count / total : 0 });
    }
  }
  return found
    .sort((a, b) => b.count - a.count || b.rate - a.rate || a.row - b.row || a.col - b.col)
    .slice(0, Math.max(0, limit));
}

const FALLBACK_LABEL: Readonly<Record<string, string>> = {
  'frame-block': '按帧段',
  'frame-random': '随机帧',
  image: '按图',
};

/** 切分方式：`按来源 · 训练 2 / 验证 1`、`按帧段`（单来源退化）等。 */
export function splitText(split: ClassifierSplit | undefined): string {
  if (!split) return '—';
  if (split.fallback) return FALLBACK_LABEL[split.fallback] ?? split.fallback;
  if (split.by === 'group') return `按来源 · 训练 ${split.trainGroups.length} / 验证 ${split.valGroups.length}`;
  return '按画面';
}

export function sizeText(size: readonly [number, number] | undefined): string {
  return size ? `${size[0]}×${size[1]}` : '—';
}

/** 目标窗口（原图像素）：中位数，括号里是 p10 ~ p90。 */
export function windowText(windowSize: ClassifierReport['windowSize']): string {
  if (!windowSize) return '—';
  const range = windowSize.p10 && windowSize.p90 ? `（${sizeText(windowSize.p10)} ~ ${sizeText(windowSize.p90)}）` : '';
  return `${sizeText(windowSize.median)}${range}`;
}
