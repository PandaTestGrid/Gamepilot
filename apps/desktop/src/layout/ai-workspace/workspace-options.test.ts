import { describe, expect, it } from 'vitest';

import { DEFAULT_CLASSIFIER_FORM } from '@/components/training/train-target';
import { buildTrainOptions, methodOfTarget, type TrainOptionsInput } from './workspace-options';

const snapshot = { images: ['f'], annotations: [] };
const imageSources = [{ recordingId: 'rec-1', frameIndex: 4 }];
const base: TrainOptionsInput = {
  target: 'detect', annotationSnapshot: snapshot, imageSources, epochs: 30, valRatio: 0.2, imgsz: 640, device: 'auto',
  name: ' ', classes: ['A', 'K'], sources: ['当前标注'], baseMode: 'scratch', base: 'yolo11n', incrementalModel: '',
  classifier: DEFAULT_CLASSIFIER_FORM,
};

describe('buildTrainOptions', () => {
  it('检测：与旧 YOLO 请求一致（无 method / mergeClasses / splitBy / classifier）', () => {
    const options = buildTrainOptions(base);
    expect(options).toEqual({
      annotationSnapshot: snapshot, imageSources, epochs: 30, valRatio: 0.2, device: 'auto', classes: ['A', 'K'],
      sources: ['当前标注'], imgsz: 640, baseModel: 'yolo11n', base: 'yolo11n',
    });
    expect('method' in options).toBe(false);
    expect('mergeClasses' in options).toBe(false);
  });

  it('检测：增量训练只带 baseModel，不带 base；名字去空白', () => {
    const options = buildTrainOptions({ ...base, baseMode: 'incremental', incrementalModel: 'old.pt', name: ' my ' });
    expect(options.baseModel).toBe('old.pt');
    expect('base' in options).toBe(false);
    expect(options.name).toBe('my');
  });

  it('定位器：method yolo + mergeClasses，imgsz 照传，基座规则同检测', () => {
    const options = buildTrainOptions({ ...base, target: 'locator', imgsz: 960 });
    expect(options).toMatchObject({ method: 'yolo', mergeClasses: true, imgsz: 960, baseModel: 'yolo11n', base: 'yolo11n' });
    expect('classifier' in options).toBe(false);
    expect('splitBy' in options).toBe(false);
  });

  it('分类器：method classifier + 按来源分组 + classifier 参数；不带 imgsz / baseModel / base / mergeClasses', () => {
    const options = buildTrainOptions({
      ...base, target: 'classifier', baseMode: 'incremental', incrementalModel: 'old.pt',
      classifier: { inputSize: [32, 96], color: 'gray', pad: 0.1, augment: 'light' },
    });
    expect(options).toMatchObject({
      method: 'classifier', splitBy: 'group', imageSources, epochs: 30, classes: ['A', 'K'],
      classifier: { inputSize: [32, 96], color: 'gray', pad: 0.1, augment: 'light' },
    });
    for (const key of ['imgsz', 'baseModel', 'base', 'mergeClasses']) expect(key in options).toBe(false);
  });

  it('没有快照时不带 annotationSnapshot / imageSources', () => {
    const options = buildTrainOptions({ ...base, annotationSnapshot: undefined });
    expect('annotationSnapshot' in options).toBe(false);
    expect('imageSources' in options).toBe(false);
  });

  it('methodOfTarget', () => {
    expect(methodOfTarget('classifier')).toBe('classifier');
    expect(methodOfTarget('locator')).toBe('yolo');
    expect(methodOfTarget('detect')).toBe('yolo');
  });
});
