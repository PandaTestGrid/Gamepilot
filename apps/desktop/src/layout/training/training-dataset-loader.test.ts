import { beforeEach, expect, it, vi } from 'vitest';
import { loadTrainingDocument } from './training-dataset-loader';
const api = vi.hoisted(() => ({ load: vi.fn(), observe: vi.fn(), release: vi.fn() }));
vi.mock('@/lib/rpc/training-datasets', () => ({ loadTrainingDataset: api.load, observeTrainingDatasetLoad: api.observe }));
const response = () => ({ id: 'data', name: '项目', mediaSessionId: 'offline:data', annotationSnapshot: { images: ['original'], annotations: [{ imageId: 0, label: '角色', rect: [1, 2, 3, 4], width: 20, height: 10 }], sources: [{ recordingId: 'take', frameIndex: 7 }] }, samples: [{ image: 'template', label: '样本', rect: [2, 3, 4, 5], width: 10, height: 10, enabled: false, source: { recordingId: 'sample-take', frameIndex: 2 } }] });
beforeEach(() => { vi.clearAllMocks(); api.observe.mockResolvedValue(api.release); api.load.mockResolvedValue(response()); });
it('hydrates data annotations and template samples with their distinct provenance without mutating wire data', async () => {
  const wire = response(); api.load.mockResolvedValue(wire);
  const document = await loadTrainingDocument('data');
  expect(document.recordings).toEqual([]);
  expect(document.marks).toMatchObject([
    { sample: false, enabled: true, image: 'original', imageSourceId: 'data:0', recordingId: 'take', frameIndex: 7 },
    { sample: true, enabled: false, image: 'template', imageSourceId: 'data:sample-0', recordingId: 'sample-take', frameIndex: 2 },
  ]);
  expect(document.marks[0]!.rect).not.toBe(wire.annotationSnapshot.annotations[0]!.rect);
  expect(document.marks[0]!.rect).toEqual(wire.annotationSnapshot.annotations[0]!.rect);
  expect(api.observe).not.toHaveBeenCalled();
});
it('subscribes before reading and releases request-scoped progress on read rejection', async () => {
  api.load.mockRejectedValue(new Error('读取失败'));
  const progress = vi.fn();
  await expect(loadTrainingDocument('data', progress)).rejects.toThrow('读取失败');
  const requestId = api.observe.mock.calls[0]![1] as string;
  expect(api.load).toHaveBeenCalledWith('data', undefined, requestId);
  expect(api.observe.mock.invocationCallOrder[0]).toBeLessThan(api.load.mock.invocationCallOrder[0]!);
  expect(api.release).toHaveBeenCalledOnce();
});
it('keeps loading when optional progress observation is unavailable and rejects unsupported offline engines', async () => {
  api.observe.mockRejectedValue(new Error('订阅不可用'));
  expect((await loadTrainingDocument('data', vi.fn())).id).toBe('data');
  api.load.mockResolvedValue({ ...response(), mediaSessionId: '' });
  await expect(loadTrainingDocument('data', vi.fn())).rejects.toThrow('引擎未支持离线数据集');
});
