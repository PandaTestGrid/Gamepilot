/** 测试用的分类器报告夹具（形状取自设计文档 §2.4.5）。 */
import type { ClassifierReport } from '@/lib/rpc';

export function reportFixture(patch: Partial<ClassifierReport> = {}): ClassifierReport {
  return {
    method: 'classifier',
    classes: ['6', '9', 'A', '大王'],
    inputSize: [32, 96],
    color: 'rgb',
    pad: 0.05,
    params: 80639,
    onnxBytes: 324355,
    opset: 17,
    epochs: 30,
    train: { samples: 1599, accuracy: 0.995 },
    val: { samples: 452, frames: 23, groups: ['rec:907e'], accuracy: 0.981, macroF1: 0.97 },
    perClass: [
      { label: '6', support: 40, correct: 34, accuracy: 0.85, lowSupport: false },
      { label: '9', support: 44, correct: 43, accuracy: 0.977, lowSupport: false },
      { label: 'A', support: 3, correct: 3, accuracy: 1, lowSupport: true },
      { label: '大王', support: 0, correct: 0, accuracy: null, lowSupport: true },
    ],
    confusion: {
      labels: ['6', '9', 'A', '大王'],
      matrix: [
        [34, 5, 1, 0],
        [1, 43, 0, 0],
        [0, 0, 3, 0],
        [0, 0, 0, 0],
      ],
    },
    windowSize: { median: [77, 255], p10: [42, 57], p90: [102, 256], aspect: 0.3 },
    split: { by: 'group', trainGroups: ['rec:6f95', 'rec:3607'], valGroups: ['rec:907e'], fallback: null },
    warnings: ['类别 大王 在验证集中没有样本，未计入每类准确率'],
    inferMsPer100: 4.8,
    ...patch,
  };
}
