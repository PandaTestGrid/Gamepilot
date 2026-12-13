import { useCallback, useEffect, useRef, useState } from 'react';
import { segmentationEstimate, segmentationRelease, type SegmentationRequest, type SegmentationEstimate } from '@/lib/rpc/segmentation';
import { useSessionStore } from '@/stores/session.store';
import { messageOf } from '@/lib/errors';
import { depthPreviewFrame } from '../depth/depth-preview-frame';
import { createDepthPreviewLoop, isBusyError } from '../depth/depth-preview-loop';
import { getNavigationCategories, type NavigationCategory } from './segmentation-categories';
import { walkableRequest } from './segmentation-walkable';

let pending: Promise<unknown> = Promise.resolve();
export type SegmentationConfig = Omit<SegmentationRequest, 'image' | 'targetId'> & { categories?: NavigationCategory[] };
export interface SegmentationSnapshot { image: string; result: SegmentationEstimate }

/** Global serialization includes cleanup: an old release cannot destroy a new run. */
export function useSegmentationPreview(deviceId: string, enabled: boolean, config: SegmentationConfig) {
  const ready = useSessionStore(state => Boolean(state.ready[deviceId]));
  const key = JSON.stringify(config);
  const context = `${deviceId}:${enabled}:${ready}:${key}`;
  const [started, setStarted] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<{ context: string; value: SegmentationSnapshot } | null>(null);
  const [error, setError] = useState<{ context: string; message: string } | null>(null);
  const running = enabled && ready && started === context;
  const stopLoop = useRef<(() => void) | null>(null);
  const stop = useCallback(() => {
    setStarted(null);
    stopLoop.current?.();
    return pending;
  }, []);
  useEffect(() => {
    if (!running) return;
    let cancelled = false;
    const requested = JSON.parse(key) as SegmentationConfig;
    const loop = createDepthPreviewLoop({
      getFrame: () => {
        const frame = useSessionStore.getState().frames[deviceId];
        return frame?.imageUrl ? { key: `${frame.ts}:${frame.index}`, image: frame.imageUrl } : null;
      },
      estimate: frameUrl => {
        const snapshot = depthPreviewFrame(deviceId, frameUrl);
        void snapshot.catch(() => undefined);
        const task = pending.catch(() => undefined).then(async () => {
          if (cancelled) throw new Error('预览已停止');
          const image = await snapshot;
          if (cancelled) throw new Error('预览已停止');
          if (!image) throw new Error('当前设备没有可用画面');
          const result = await segmentationEstimate({ ...requested, ...(requested.mode === 'semantic' ? { textPrompts: [], examples: [] } : {}), ...walkableRequest(getNavigationCategories(requested), deviceId), image, targetId: deviceId });
          if (result.targetId !== deviceId || !result.maskImage || result.width <= 0 || result.height <= 0) throw new Error('分割结果无效');
          return { image, result };
        });
        pending = task;
        return task;
      },
      onResult: value => setSnapshot({ context, value }),
      isTransient: isBusyError,
      onError: reason => { setError({ context, message: messageOf(reason) }); setStarted(null); },
    });
    const cleanup = () => {
      if (cancelled) return;
      cancelled = true;
      loop.stop();
      pending = pending.catch(() => undefined).then(() => segmentationRelease()).catch(() => undefined);
    };
    stopLoop.current = cleanup;
    return () => { cleanup(); if (stopLoop.current === cleanup) stopLoop.current = null; };
  }, [context, deviceId, key, running]);
  // Invalidate the start token, including when returning to a previously used configuration.
  const [previous, setPrevious] = useState(context);
  if (previous !== context) { setPrevious(context); setStarted(null); setSnapshot(null); setError(null); }
  return {
    ready, running, stop,
    snapshot: snapshot?.context === context ? snapshot.value : null,
    error: error?.context === context ? error.message : null,
    toggle: () => { setError(null); setSnapshot(null); setStarted(running ? null : context); },
  };
}
