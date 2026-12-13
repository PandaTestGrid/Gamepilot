import { useEffect, useMemo, useState } from 'react';
import type { RecordingTake } from '@/lib/recording-take';
import type { ExampleMark } from '@/features/device/yolo/dialog/types';
import { saveTrainingDataset } from '@/lib/rpc/training-datasets';
import { TrainingDatasetSaveController } from './training-dataset-save-controller';

/** React only owns subscription lifetime; the controller owns revision/transport state. */
export function useTrainingDatasetSave(id: string, deviceId?: string, initial?: {
  readonly marks: readonly ExampleMark[];
  readonly recordings?: readonly RecordingTake[];
}) {
  const [state, setState] = useState('');
  const controller = useMemo(() => new TrainingDatasetSaveController({
    deviceId,
    initial,
    // 模板样本只在真的有的时候才带上：纯标注数据集的请求保持原样。
    write: (payload, recordings) =>
      payload.samples.length
        ? saveTrainingDataset(
            id,
            payload.annotationSnapshot,
            payload.imageSources,
            deviceId && recordings !== undefined ? { deviceId, recordings } : undefined,
            payload.samples,
          )
        : deviceId && recordings !== undefined
          ? saveTrainingDataset(id, payload.annotationSnapshot, payload.imageSources, { deviceId, recordings })
          : saveTrainingDataset(id, payload.annotationSnapshot, payload.imageSources),
  // Initial is a hydration baseline, not a dependency: editor notifications own later revisions.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [id, deviceId]);
  useEffect(() => controller.subscribe(setState), [controller]);
  return { save: controller.save, changed: controller.changed, flush: controller.flush, state };
}
