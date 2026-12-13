/** 训练对象：检测（YOLO）/ 定位器（YOLO + mergeClasses）/ 分类器；与表单选项共用的常量。 */
import type { ClassifierInputSize, ClassifierTrainOptions } from '@/lib/rpc';

export type TrainTarget = 'detect' | 'locator' | 'classifier';

export const TARGET_OPTIONS: ReadonlyArray<{ value: TrainTarget; label: string }> = [
  { value: 'detect', label: '检测 YOLO' },
  { value: 'locator', label: '定位器' },
  { value: 'classifier', label: '分类器' },
];

/** 图像尺寸默认值：定位器要看清小目标，默认 960。 */
export const DEFAULT_IMGSZ: Readonly<Record<'detect' | 'locator', number>> = { detect: 640, locator: 960 };

/** 分类器界面里的参数（引擎 `classifier` 参数的受控子集）。 */
export interface ClassifierFormValue {
  readonly inputSize: ClassifierInputSize;
  readonly color: NonNullable<ClassifierTrainOptions['color']>;
  readonly pad: number;
  readonly augment: NonNullable<ClassifierTrainOptions['augment']>;
}

export const DEFAULT_CLASSIFIER_FORM: ClassifierFormValue = {
  inputSize: 'auto',
  color: 'rgb',
  pad: 0.05,
  augment: 'standard',
};

/** 引擎只接受这几种 `[w,h]`；`auto` 由引擎按框宽高比挑。 */
export const CLASSIFIER_SIZES: ReadonlyArray<readonly [number, number]> = [
  [48, 48],
  [32, 96],
  [64, 64],
  [96, 32],
];

export function sizeKey(size: ClassifierInputSize): string {
  return size === 'auto' ? 'auto' : `${size[0]}x${size[1]}`;
}

export function parseSizeKey(key: string): ClassifierInputSize {
  return CLASSIFIER_SIZES.find((size) => sizeKey(size) === key) ?? 'auto';
}

/** 训练产物是否不是「全局检测模型」（定位器 / 分类器不适用 `yolo.model.set`）。 */
export function isSwitchable(target: TrainTarget): boolean {
  return target === 'detect';
}
