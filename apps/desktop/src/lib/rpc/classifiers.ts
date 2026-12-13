/**
 * 分类器登记表 RPC（`classifier.*`）：训练产物 `<name>.onnx/.json/.report.json` 在引擎侧
 * `config_dir()/classifiers/`，不进 YOLO 模型目录，也不参与 `yolo.model.set`。
 *
 * 字段名与引擎契约（docs/classifier-training-design.md §2.2.3）严格一致。
 */
import { rpc } from './transport';
import type { ClassifierReport } from './training';

/** 目标窗口（训练框的原图像素尺寸 `[w,h]`）统计。 */
export interface ClassifierWindowSize {
  readonly median: readonly [number, number];
  readonly p10: readonly [number, number];
  readonly p90: readonly [number, number];
}

/** 一个已登记分类器的元信息。 */
export interface ClassifierDetail {
  /** 不含扩展名 */
  readonly name: string;
  /** 输出索引顺序 */
  readonly classes: readonly string[];
  /** `[w,h]` */
  readonly inputSize: readonly [number, number];
  readonly color: 'rgb' | 'gray';
  readonly pad: number;
  readonly windowSize?: ClassifierWindowSize;
  readonly metrics?: { readonly valAccuracy?: number; readonly trainAccuracy?: number };
  readonly createdAt?: string;
  readonly sizeMb?: number;
  readonly params?: number;
}

export interface ClassifierModelsPayload {
  readonly models: readonly ClassifierDetail[];
  readonly dir: string;
}

export function classifierModels(): Promise<ClassifierModelsPayload> {
  return rpc<ClassifierModelsPayload>('classifier.models', {});
}

/** 完整训练报告（含混淆矩阵）；不存在时引擎报「分类器不存在」。 */
export function classifierReport(name: string): Promise<ClassifierReport> {
  return rpc<ClassifierReport>('classifier.report', { name });
}

export function classifierRemove(
  name: string,
): Promise<{ readonly removed: boolean; readonly models: readonly ClassifierDetail[] }> {
  return rpc<{ readonly removed: boolean; readonly models: readonly ClassifierDetail[] }>('classifier.remove', { name });
}
