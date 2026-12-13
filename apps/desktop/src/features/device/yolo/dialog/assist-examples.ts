/**
 * 送给本地 YOLOE 辅助标注的示例框（数据标注的实时检测与批量标注共用）。
 *
 * 两件事必须在这里做，否则每次请求都要传几十 MB：
 * 1. 每个类别最多留少量示例：worker 对同类别的向量取平均，几十个和几个结果几乎一致，
 *    但每个示例都要单独重建视觉向量（约 0.09s/个）；
 * 2. 示例图只在变化时带一次（`withImages`）：引擎按「模型 + 类别 + 框」把参考图落盘缓存，
 *    之后只传框即可。
 */
import type { YoloAssistWarmupExample } from '@/lib/rpc';
import { isSampleMark, type ExampleMark } from './types';

/** 与引擎侧 `MAX_EXAMPLES_PER_LABEL` 对齐（引擎收到后还会再裁一次）。 */
export const MAX_ASSIST_EXAMPLES_PER_LABEL = 8;

interface Labeled {
  readonly label: string;
}

/** 每个类别最多保留 `MAX_ASSIST_EXAMPLES_PER_LABEL` 个，超出部分丢弃。 */
export function capExamplesPerLabel<T extends Labeled>(items: readonly T[]): T[] {
  const counts = new Map<string, number>();
  const kept: T[] = [];
  for (const item of items) {
    const used = counts.get(item.label) ?? 0;
    if (used >= MAX_ASSIST_EXAMPLES_PER_LABEL) continue;
    counts.set(item.label, used + 1);
    kept.push(item);
  }
  return kept;
}

/**
 * 选哪些框当模板（YOLOE 视觉提示）。
 *
 * - 某个类别只要还有样本，就**只认它启用的样本**：把样本关掉等于这个类别不再参与检测；
 * - 一个样本都没有的类别（纯标注工作流），才退回用它启用的标注当示例，
 *   保留「实时检测 → 采纳 → 继续检测」自我强化。
 */
export function templateExampleMarks(marks: readonly ExampleMark[]): ExampleMark[] {
  const labelsWithSamples = new Set(
    marks.filter(isSampleMark).map((mark) => mark.label.trim()).filter(Boolean),
  );
  return marks.filter((mark) => {
    if (!mark.enabled) return false;
    return isSampleMark(mark) || !labelsWithSamples.has(mark.label.trim());
  });
}

interface ExampleSource extends Labeled {
  readonly rect: readonly [number, number, number, number];
  readonly image?: string;
}

/** 转成引擎要的示例列表：按类别裁剪，`withImages` 为假时只传框。 */
export function assistExamples(
  marks: readonly ExampleSource[],
  withImages: boolean,
): YoloAssistWarmupExample[] {
  return capExamplesPerLabel(marks).map((item) => ({
    rect: item.rect,
    label: item.label,
    ...(withImages && item.image ? { image: item.image } : {}),
  }));
}
