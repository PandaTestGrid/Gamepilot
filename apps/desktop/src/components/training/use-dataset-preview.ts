/**
 * 打开弹窗时拉一次数据集体检，并把「默认全选」交给调用方。
 *
 * 从 TrainDialog 抽出的副作用，避免主弹窗行数超限；重试/加载状态一起管。
 * 体检的真实进度由引擎逐份文档、逐张图片推送，前端只订阅，不按时间推进。
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { messageOf } from '@/lib/errors';
import type { AnnotationSnapshot, TrainImageSource } from '@/lib/rpc/training';
import { datasetPreview, observeDatasetPreview, type DatasetPreview, type DatasetPreviewProgress } from '@/lib/rpc';

export function useDatasetPreview(
  open: boolean,
  seed: (preview: DatasetPreview) => void,
  annotationSnapshot?: AnnotationSnapshot,
  imageSources?: readonly TrainImageSource[],
): {
  preview: DatasetPreview | null;
  loading: boolean;
  previewError: string | null;
  progress: DatasetPreviewProgress | null;
  reload: () => Promise<void>;
} {
  const [preview, setPreview] = useState<DatasetPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [progress, setProgress] = useState<DatasetPreviewProgress | null>(null);
  const seedRef = useRef(seed);

  useEffect(() => {
    seedRef.current = seed;
  }, [seed]);

  const read = useCallback(async (isActive: () => boolean): Promise<void> => {
    const requestId = crypto.randomUUID();
    // 进度是可选的观测能力：订阅失败不应拖垮体检本身。
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await observeDatasetPreview(requestId, (value) => {
        if (isActive()) setProgress(value);
      });
    } catch {
      unlisten = undefined;
    }
    if (isActive()) setProgress(null);
    try {
      const result = await datasetPreview({
        ...(annotationSnapshot ? { annotationSnapshot } : {}),
        ...(annotationSnapshot && imageSources ? { imageSources } : {}),
        requestId,
      });
      if (!isActive()) return;
      setPreview(result);
      seedRef.current(result);
    } finally {
      unlisten?.();
    }
  }, [annotationSnapshot, imageSources]);

  useEffect(() => {
    if (!open) {
      return;
    }
    let disposed = false;
    // 放到微任务里启动：首次渲染不触发级联 setState，进度订阅仍是首帧之后的第一件事。
    void Promise.resolve()
      .then(() => read(() => !disposed))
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
  }, [open, read]);

  const reload = useCallback(async (): Promise<void> => {
    setLoading(true);
    setPreviewError(null);
    try {
      await read(() => true);
    } catch (err) {
      setPreviewError(messageOf(err));
    } finally {
      setLoading(false);
    }
  }, [read]);

  return { preview, loading, previewError, progress, reload };
}
