/** 训练参数组装（纯函数）：检测 / 定位器 / 分类器各自的 `model.train.start` 载荷。 */
import type { ClassifierFormValue, TrainTarget } from '@/components/training/train-target';
import type { AnnotationSnapshot, TrainImageSource, TrainMethod, TrainStartOptions } from '@/lib/rpc';

export type WorkspaceBaseMode = 'scratch' | 'incremental';
export type WorkspaceBasePreset = 'yolo11n' | 'yolo11s';

export function methodOfTarget(target: TrainTarget): TrainMethod {
  return target === 'classifier' ? 'classifier' : 'yolo';
}

export interface TrainOptionsInput {
  readonly target: TrainTarget;
  readonly annotationSnapshot?: AnnotationSnapshot;
  readonly imageSources?: readonly TrainImageSource[];
  readonly epochs: number;
  readonly valRatio: number;
  readonly imgsz: number;
  readonly device: NonNullable<TrainStartOptions['device']>;
  readonly name: string;
  readonly classes: readonly string[];
  readonly sources: readonly string[];
  readonly baseMode: WorkspaceBaseMode;
  readonly base: WorkspaceBasePreset;
  readonly incrementalModel: string;
  readonly classifier: ClassifierFormValue;
}

export function buildTrainOptions(input: TrainOptionsInput): TrainStartOptions {
  const { target, annotationSnapshot, imageSources, name } = input;
  const common: TrainStartOptions = {
    ...(annotationSnapshot ? { annotationSnapshot } : {}),
    ...(annotationSnapshot && imageSources ? { imageSources } : {}),
    epochs: input.epochs,
    valRatio: input.valRatio,
    device: input.device,
    classes: [...input.classes],
    sources: [...input.sources],
    ...(name.trim() ? { name: name.trim() } : {}),
  };
  if (target === 'classifier') {
    // 分类器：不带 imgsz / 基座；按来源分组切分验证集
    const { inputSize, color, pad, augment } = input.classifier;
    return { ...common, method: 'classifier', splitBy: 'group', classifier: { inputSize, color, pad, augment } };
  }
  return {
    ...common,
    ...(target === 'locator' ? { method: 'yolo' as const, mergeClasses: true } : {}),
    imgsz: input.imgsz,
    baseModel: input.baseMode === 'incremental' ? input.incrementalModel : input.base,
    ...(input.baseMode === 'scratch' ? { base: input.base } : {}),
  };
}
