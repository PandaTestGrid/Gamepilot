import { loadTrainingDataset, observeTrainingDatasetLoad, type TrainingDatasetProgress } from '@/lib/rpc/training-datasets';
import type { RecordingTake } from '@/lib/recording-take';
import type { ExampleMark } from '@/features/device/yolo/dialog/types';
import { trainingRead } from './training-load';

export type TrainingDocument = { id: string; name: string; mediaSessionId: string; marks: ExampleMark[]; recordings?: RecordingTake[] };

export async function loadTrainingDocument(id: string, onProgress?: (progress: TrainingDatasetProgress) => void): Promise<TrainingDocument> {
  const requestId = crypto.randomUUID();
  // 进度是可选的观测能力：订阅失败仍然照常加载。
  let unlisten: (() => void) | undefined;
  if (onProgress) {
    try { unlisten = await observeTrainingDatasetLoad(id, requestId, onProgress); } catch { unlisten = undefined; }
  }
  const value = await trainingRead(loadTrainingDataset(id, undefined, onProgress ? requestId : undefined)).finally(() => unlisten?.());
  if (!value.mediaSessionId?.trim()) throw new Error('引擎未支持离线数据集，请重启引擎后重试');
  // 图片来源（哪段录像的第几帧）跟着一起读回来，重新打开后资源库还按「帧 N」分组
  const sources = value.annotationSnapshot.sources ?? [];
  return {
    id: value.id,
    name: value.name,
    mediaSessionId: value.mediaSessionId,
    recordings: value.recordings ?? [],
    marks: [
      ...value.annotationSnapshot.annotations.map((item, index): ExampleMark => {
        const source = sources[item.imageId] ?? null;
        return {
          id: `dataset-${index}`,
          imageSourceId: `${value.id}:${item.imageId}`,
          ...(source ? { recordingId: source.recordingId, frameIndex: source.frameIndex } : {}),
          sample: false,
          enabled: true,
          color: '#4ade80',
          image: value.annotationSnapshot.images[item.imageId]!,
          label: item.label,
          rect: [...item.rect],
          width: item.width,
          height: item.height,
        };
      }),
      // 模板样本跟数据集一起存：重开数据集后 YOLOE 还能直接用。
      ...(value.samples ?? []).map((sample, index): ExampleMark => ({
        id: `dataset-sample-${index}`,
        imageSourceId: `${value.id}:sample-${index}`,
        ...(sample.source ? { recordingId: sample.source.recordingId, frameIndex: sample.source.frameIndex } : {}),
        sample: true,
        enabled: sample.enabled !== false,
        color: '#60a5fa',
        image: sample.image,
        label: sample.label,
        rect: [...sample.rect],
        width: sample.width,
        height: sample.height,
      })),
    ],
  };
}

