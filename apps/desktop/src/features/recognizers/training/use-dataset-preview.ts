/**
 * 打开弹窗时拉一次数据集体检，并把「默认全选」交给调用方。
 *
 * 从 TrainDialog 抽出的副作用，避免主弹窗行数超限；重试/加载状态一起管。
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { messageOf } from '@/lib/errors';
import { datasetPreview, type DatasetPreview } from '@/lib/rpc';

export function useDatasetPreview(
  open: boolean,
  seed: (preview: DatasetPreview) => void,
): {
  preview: DatasetPreview | null;
  loading: boolean;
  previewError: string | null;
  reload: () => Promise<void>;
} {
  const [preview, setPreview] = useState<DatasetPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const seedRef = useRef(seed);

  useEffect(() => {
    seedRef.current = seed;
  }, [seed]);

  useEffect(() => {
    if (!open) {
      return;
    }
    let disposed = false;
    void datasetPreview()
      .then((result) => {
        if (!disposed) {
          setPreview(result);
          seedRef.current(result);
        }
      })
      .catch((err: unknown) => {
        if (!disposed) {
          setPreviewError(messageOf(err));
        }
      })
      .finally(() => {
        if (!disposed) {
          setLoading(false);
        }
      });
    return () => {
      disposed = true;
    };
  }, [open]);

  const reload = useCallback(async (): Promise<void> => {
    setLoading(true);
    setPreviewError(null);
    try {
      const result = await datasetPreview();
      setPreview(result);
      seedRef.current(result);
    } catch (err) {
      setPreviewError(messageOf(err));
    } finally {
      setLoading(false);
    }
  }, []);

  return { preview, loading, previewError, reload };
}
