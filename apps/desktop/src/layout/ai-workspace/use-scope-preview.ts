import { useEffect, useState } from 'react';
import { datasetPreview, type DatasetPreview } from '@/lib/rpc';
import type { AnnotationSnapshot, TrainImageSource, TrainMethod } from '@/lib/rpc/training';
import { messageOf } from '@/lib/errors';

/**
 * Global preview supplies filter options; this separate request supplies the exact intersection.
 * `method: 'classifier'` never reuses the global preview: blockers are counted per box and `groups` come from this request.
 */
export function useScopePreview(
  preview: DatasetPreview | null,
  sources: readonly string[],
  classes: readonly string[],
  annotationSnapshot?: AnnotationSnapshot,
  imageSources?: readonly TrainImageSource[],
  method: TrainMethod = 'yolo',
) {
  const key = JSON.stringify([sources, classes, method]);
  const [result, setResult] = useState<{ key: string; base: DatasetPreview; preview: DatasetPreview | null; error: string | null } | null>(null);
  const all = method === 'yolo' && !!preview && sources.length === (preview.sources ?? []).length && classes.length === preview.classes.length;
  const empty = !sources.length || !classes.length;
  useEffect(() => {
    if (!preview || all || empty) return;
    let disposed = false;
    const timer = window.setTimeout(() => {
      void datasetPreview({
        sources: [...sources], classes: [...classes],
        ...(annotationSnapshot ? { annotationSnapshot } : {}),
        ...(annotationSnapshot && imageSources ? { imageSources } : {}),
        ...(method === 'classifier' ? { method } : {}),
      }).then((selected) => {
        if (!disposed) setResult({ key, base: preview, preview: selected, error: null });
      }).catch((error: unknown) => {
        if (!disposed) setResult({ key, base: preview, preview: null, error: messageOf(error) });
      });
    }, 150);
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [preview, all, empty, key, sources, classes, annotationSnapshot, imageSources, method]);
  if (!preview) return { preview: null, loading: false, error: null };
  if (all) return { preview, loading: false, error: null };
  if (empty) return { preview: { ...preview, totalImages: 0, totalBoxes: 0, samples: [], blockers: [], warnings: [] }, loading: false, error: null };
  if (result?.key === key && result.base === preview) return { preview: result.preview, loading: false, error: result.error };
  return { preview: result?.base === preview ? result.preview : preview, loading: true, error: null };
}
