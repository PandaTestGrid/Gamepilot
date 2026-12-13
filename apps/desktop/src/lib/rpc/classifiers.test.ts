import { beforeEach, expect, it, vi } from 'vitest';
import { classifierModels, classifierRemove, classifierReport } from './classifiers';
import { datasetPreview, trainStart } from './training';
import { rpc } from './transport';

vi.mock('./transport', () => ({ rpc: vi.fn(), onEngineMessage: vi.fn() }));

beforeEach(() => vi.mocked(rpc).mockReset());

it('classifier.* 方法名与参数形状与契约一致', async () => {
  vi.mocked(rpc).mockResolvedValue({ models: [], dir: 'd', removed: true });
  await classifierModels();
  expect(rpc).toHaveBeenLastCalledWith('classifier.models', {});
  await classifierReport('cls-1');
  expect(rpc).toHaveBeenLastCalledWith('classifier.report', { name: 'cls-1' });
  await classifierRemove('cls-1');
  expect(rpc).toHaveBeenLastCalledWith('classifier.remove', { name: 'cls-1' });
});

it('train.start 与 dataset.preview 原样透传 method / imageSources / classifier 参数', async () => {
  vi.mocked(rpc).mockResolvedValue({ jobId: 'j', name: 'n', method: 'classifier', annotationSnapshot: true, annotationFrameIdentity: true });
  const snapshot = { images: ['a'], annotations: [] };
  const imageSources = [{ recordingId: 'r', frameIndex: 0 }];
  await trainStart({ method: 'classifier', splitBy: 'group', annotationSnapshot: snapshot, imageSources, classifier: { inputSize: [32, 96], pad: 0.05 } });
  expect(rpc).toHaveBeenLastCalledWith('model.train.start', expect.objectContaining({
    method: 'classifier', splitBy: 'group', imageSources, classifier: { inputSize: [32, 96], pad: 0.05 },
  }));
  await datasetPreview({ annotationSnapshot: snapshot, imageSources, method: 'classifier' });
  expect(rpc).toHaveBeenLastCalledWith('model.dataset.preview', { annotationSnapshot: snapshot, imageSources, method: 'classifier' });
});
