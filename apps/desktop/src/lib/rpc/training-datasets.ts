import { onEngineMessage, rpc } from './transport';
import type { RecordingTake } from '@/lib/recording-take';
import type { ImageSource, SamplePayload } from '@/lib/annotation-snapshot';
import type { AnnotationSnapshot } from './training';

export interface TrainingDataset { readonly id: string; readonly name: string; readonly updatedAt?: string; readonly images: number; readonly boxes: number }
export const listTrainingDatasets = () => rpc<{ datasets: TrainingDataset[] }>('training.dataset.list', {});
export const createTrainingDataset = (name: string) => rpc<{ id: string; name: string }>('training.dataset.create', { name });
/** `annotationSnapshot.sources` = 每张图片的来源（哪段录像的第几帧），没有就是 null；`samples` = 模板样本。 */
export interface TrainingDatasetProgress {
  readonly phase: 'metadata' | 'assets' | 'recordings' | 'complete';
  readonly completed: number;
  readonly total: number;
}

export const loadTrainingDataset = (id: string, deviceId?: string, requestId?: string) =>
  rpc<{ id: string; name: string; mediaSessionId: string; recordings?: RecordingTake[]; samples?: SamplePayload[]; annotationSnapshot: AnnotationSnapshot & { readonly sources?: readonly (ImageSource | null)[] } }>(
    'training.dataset.load',
    { id, ...(deviceId ? { deviceId } : {}), ...(requestId ? { requestId } : {}) },
  );
/** Subscribe before issuing the read, and isolate concurrent loads with a request identity. */
export async function observeTrainingDatasetLoad(
  datasetId: string,
  requestId: string,
  onProgress: (progress: TrainingDatasetProgress) => void,
): Promise<() => void> {
  return onEngineMessage((method, params) => {
    if (method !== 'training.dataset.load.progress' || params.requestId !== requestId || params.datasetId !== datasetId) return;
    const { phase, completed, total } = params;
    if (phase !== 'metadata' && phase !== 'assets' && phase !== 'recordings' && phase !== 'complete') return;
    if ((phase === 'metadata' || phase === 'recordings') && completed === null && total === null) {
      onProgress({ phase, completed: 0, total: 0 });
      return;
    }
    if (typeof completed !== 'number' || typeof total !== 'number' || !Number.isSafeInteger(completed) || !Number.isSafeInteger(total) || completed < 0 || total < completed) return;
    onProgress({ phase, completed, total });
  });
}

export const saveTrainingDataset = (
  id: string,
  annotationSnapshot: AnnotationSnapshot,
  imageSources?: readonly (ImageSource | null)[],
  media?: { deviceId: string; recordings: readonly RecordingTake[] },
  samples?: readonly SamplePayload[],
) =>
  rpc<{ id: string; name: string; images: number; boxes: number; recordingsSaved?: boolean; recordingCount?: number }>('training.dataset.save', {
    id,
    annotationSnapshot,
    ...(imageSources ? { imageSources } : {}),
    ...(media ?? {}),
    ...(samples ? { samples } : {}),
  });
