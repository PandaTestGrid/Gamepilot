import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { DatasetPreview } from '@/lib/rpc';
import type { AnnotationSnapshot } from '@/lib/rpc/training';
import { usePreviewPage } from './use-preview-page';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@/lib/rpc', () => ({ datasetPreview: request }));
const base = { totalImages: 30, sampleTotal: 25, samples: [], blockers: [], warnings: [] } as unknown as DatasetPreview;
const snapshot: AnnotationSnapshot = {
  images: ['frame-a', 'frame-b'],
  annotations: [{ imageId: 1, label: 'x', rect: [0, 0, 1, 1], width: 100, height: 100 }],
};
afterEach(() => vi.resetAllMocks());

it('requests real later pages with exact scope and complete original snapshot', async () => {
  const lastPage = { ...base, sampleOffset: 24, samples: [{ source: 'image-25', label: 'x', image: 'image', width: 1, height: 1, rect: [0, 0, 1, 1] }] } as DatasetPreview;
  request.mockResolvedValue(lastPage);
  const { result } = renderHook(() => usePreviewPage(base, base, ['workflow'], ['x'], snapshot));
  expect(result.current.pageCount).toBe(3);
  expect(request).not.toHaveBeenCalled();
  act(() => result.current.goToPage(3));
  expect(result.current.loading).toBe(true);
  expect(result.current.preview).toBeNull();
  await waitFor(() => expect(result.current.preview).toBe(lastPage));
  expect(request).toHaveBeenCalledWith({ sources: ['workflow'], classes: ['x'], annotationSnapshot: snapshot, sampleOffset: 24, sampleLimit: 12 });
  act(() => result.current.goToPage(1));
  expect(result.current.preview).toBe(base);
  expect(result.current.loading).toBe(false);
});

it('resets scope, snapshot and refreshed data to page one, ignoring stale responses', async () => {
  let finishOld!: (value: DatasetPreview) => void;
  request.mockImplementationOnce(() => new Promise<DatasetPreview>((resolve) => { finishOld = resolve; }));
  const initialProps: { sources: string[]; first: DatasetPreview | null; annotationSnapshot: AnnotationSnapshot } = {
    sources: ['a'], first: base, annotationSnapshot: snapshot,
  };
  const { result, rerender } = renderHook(({ sources, first, annotationSnapshot }) =>
    usePreviewPage(base, first, sources, ['x'], annotationSnapshot), {
    initialProps,
  });
  act(() => result.current.goToPage(2));
  rerender({ sources: ['b'], first: null, annotationSnapshot: snapshot });
  expect(result.current.page).toBe(1);
  expect(result.current.preview).toBeNull();
  expect(result.current.loading).toBe(true);
  const selected = { ...base, totalImages: 3, sampleTotal: 3 };
  rerender({ sources: ['b'], first: selected, annotationSnapshot: snapshot });
  await act(async () => { finishOld({ ...base, sampleOffset: 12 }); await Promise.resolve(); });
  expect(result.current.preview).toBe(selected);
  expect(result.current.pageCount).toBe(1);
  rerender({ sources: ['b'], first: base, annotationSnapshot: { ...snapshot } });
  expect(result.current.page).toBe(1);
});

it('reports errors, retries the same page, and does not request empty selections', async () => {
  request.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ...base, sampleOffset: 12 });
  const { result, rerender } = renderHook(({ sources }) => usePreviewPage(base, base, sources, ['x']), { initialProps: { sources: ['a'] } });
  act(() => result.current.goToPage(2));
  await waitFor(() => expect(result.current.error).toBe('offline'));
  expect(result.current.loading).toBe(false);
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.preview?.sampleOffset).toBe(12));
  expect(result.current.error).toBeNull();
  rerender({ sources: [] });
  expect(result.current.total).toBe(0);
  expect(result.current.preview).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
});

it('refreshing global data resets page and older requests cannot revive it', async () => {
  request.mockResolvedValue({ ...base, sampleOffset: 12 });
  const { result, rerender } = renderHook(({ preview }) => usePreviewPage(preview, preview, ['a'], ['x']), { initialProps: { preview: base } });
  act(() => result.current.goToPage(2));
  await waitFor(() => expect(result.current.page).toBe(2));
  const refreshed = { ...base };
  rerender({ preview: refreshed });
  expect(result.current.page).toBe(1);
  expect(result.current.preview).toBe(refreshed);
});

it('后续页请求也带 imageSources 与 classifier method（有快照时）', async () => {
  request.mockResolvedValue({ ...base, sampleOffset: 12 });
  const imageSources = [{ recordingId: 'r', frameIndex: 1 }, null];
  const { result } = renderHook(() => usePreviewPage(base, base, ['w'], ['x'], snapshot, imageSources, 'classifier'));
  act(() => result.current.goToPage(2));
  await waitFor(() => expect(request).toHaveBeenCalled());
  expect(request).toHaveBeenCalledWith({
    sources: ['w'], classes: ['x'], annotationSnapshot: snapshot, imageSources, method: 'classifier', sampleOffset: 12, sampleLimit: 12,
  });
});