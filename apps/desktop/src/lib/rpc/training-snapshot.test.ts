import { expect, it, vi } from 'vitest';
import { datasetPreview } from './training';
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('./transport', () => ({ rpc: request }));
const snapshot = { images: ['new'], annotations: [{ imageId: 0, label: 'new', rect: [0, 0, 1, 1] as const, width: 1, height: 1 }] };
it('older engines ignoring snapshot must not show workspace historical data', async () => {
  request.mockResolvedValue({ totalImages: 999, samples: ['old'] });
  await expect(datasetPreview({ annotationSnapshot: snapshot })).rejects.toThrow('请重启引擎');
});
it('confirmed snapshot response is accepted and source payload preserved', async () => {
  const response = { annotationSnapshot: true, annotationFrameIdentity: true, totalImages: 1 };
  request.mockResolvedValue(response);
  await expect(datasetPreview({ annotationSnapshot: snapshot })).resolves.toBe(response);
  expect(request).toHaveBeenLastCalledWith('model.dataset.preview', { annotationSnapshot: snapshot });
});
it('rejects running snapshot engines that still collapse frame identities', async () => {
  request.mockResolvedValue({ annotationSnapshot: true, totalImages: 4 });
  await expect(datasetPreview({ annotationSnapshot: snapshot })).rejects.toThrow('引擎版本未更新');
});
it('legacy workspace mode stays compatible without snapshot marker', async () => {
  request.mockResolvedValue({ totalImages: 4 });
  await expect(datasetPreview()).resolves.toEqual({ totalImages: 4 });
});
