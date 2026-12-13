import { useEffect, useMemo, useState } from 'react';
import { datasetPreview, type DatasetPreview } from '@/lib/rpc';
import type { AnnotationSnapshot, TrainImageSource, TrainMethod } from '@/lib/rpc/training';
import { messageOf } from '@/lib/errors';

export const PREVIEW_PAGE_SIZE = 12;

/** Page requests keep the full snapshot and exact selection used by the scope preview. */
export function usePreviewPage(
  base: DatasetPreview | null,
  firstPage: DatasetPreview | null,
  sources: readonly string[],
  classes: readonly string[],
  annotationSnapshot?: AnnotationSnapshot,
  imageSources?: readonly TrainImageSource[],
  method: TrainMethod = 'yolo',
) {
  const selection = JSON.stringify([sources, classes]);
  const context = useMemo(
    () => ({ base, selection, annotationSnapshot, imageSources, method }),
    [base, selection, annotationSnapshot, imageSources, method],
  );
  const [navigation, setNavigation] = useState({ context, offset: 0, attempt: 0 });
  if (navigation.context !== context) {
    setNavigation({ context, offset: 0, attempt: 0 });
  }
  const offset = navigation.context === context ? navigation.offset : 0;
  const attempt = navigation.attempt;
  const [result, setResult] = useState<{
    context: typeof context; offset: number; attempt: number;
    preview: DatasetPreview | null; error: string | null;
  } | null>(null);
  const empty = !sources.length || !classes.length;
  useEffect(() => {
    if (!base || !firstPage || empty || offset === 0) return;
    let disposed = false;
    const [selectedSources, selectedClasses] = JSON.parse(context.selection) as [string[], string[]];
    void datasetPreview({
      sources: selectedSources, classes: selectedClasses,
      ...(context.annotationSnapshot ? { annotationSnapshot: context.annotationSnapshot } : {}),
      ...(context.annotationSnapshot && context.imageSources ? { imageSources: context.imageSources } : {}),
      ...(context.method === 'classifier' ? { method: context.method } : {}),
      sampleOffset: offset, sampleLimit: PREVIEW_PAGE_SIZE,
    }).then((preview) => {
      if (!disposed) setResult({ context, offset, attempt, preview, error: null });
    }).catch((error: unknown) => {
      if (!disposed) setResult({ context, offset, attempt, preview: null, error: messageOf(error) });
    });
    return () => { disposed = true; };
  }, [base, firstPage, empty, context, offset, attempt]);

  const current = result?.context === context && result.offset === offset && result.attempt === attempt ? result : null;
  const preview = empty ? null : offset === 0 ? firstPage : current?.preview ?? null;
  const total = empty ? 0 : (preview?.sampleTotal ?? firstPage?.sampleTotal ?? firstPage?.totalImages ?? 0);
  const pageCount = Math.max(1, Math.ceil(total / PREVIEW_PAGE_SIZE));
  return {
    preview,
    offset,
    page: Math.floor(offset / PREVIEW_PAGE_SIZE) + 1,
    pageCount,
    total,
    loading: !!base && !empty && (!firstPage || (offset > 0 && !current)),
    error: offset > 0 ? current?.error ?? null : null,
    goToPage: (page: number) => setNavigation((value) => ({
      context, offset: (Math.max(1, Math.min(pageCount, page)) - 1) * PREVIEW_PAGE_SIZE, attempt: value.attempt + 1,
    })), 
    retry: () => setNavigation((value) => ({ ...value, attempt: value.attempt + 1 })),
  };
}
