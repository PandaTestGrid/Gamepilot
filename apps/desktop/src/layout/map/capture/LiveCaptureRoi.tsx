/** Leaf stream subscription; scanning pauses never freeze the source ROI. Frame timestamps are epoch seconds. */
import { useEffect, useState } from 'react';
import { useSessionStore } from '@/stores/session.store';
import type { NormRect } from '@/types';
export function LiveCaptureRoi({ deviceId, roi }: { readonly deviceId: string | null; readonly roi: NormRect | null }) {
  const frame = useSessionStore(state => deviceId ? state.frames[deviceId] : undefined);
  const ready = useSessionStore(state => Boolean(deviceId && state.ready[deviceId]));
  const [now, setNow] = useState(Date.now);
  const [failedUrl, setFailedUrl] = useState('');
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);
  if (!deviceId || !roi) return null;
  if (!ready) return <span role="status" className="text-badge text-dim">源设备未连接</span>;
  if (!frame || now - frame.ts * 1000 > 3000 || failedUrl === frame.imageUrl) return <span role="status" className="text-badge text-dim">等待实时画面</span>;
  const [rx, ry, rw, rh] = roi;
  if (![rx, ry, rw, rh].every(Number.isFinite) || frame.resolution[0] <= 0 || frame.resolution[1] <= 0) return null;
  const x = Math.max(0, Math.min(1, rx)), y = Math.max(0, Math.min(1, ry));
  const width = Math.min(1 - x, rw), height = Math.min(1 - y, rh);
  if (width <= 0 || height <= 0) return null;
  return <div data-testid="live-capture-roi" className="relative shrink-0 overflow-hidden" style={{ width: `min(100%, ${160 * (frame.resolution[0] * width) / (frame.resolution[1] * height)}px)`, aspectRatio: (frame.resolution[0] * width) / (frame.resolution[1] * height) }}>
    <img alt="实时选区画面" src={frame.imageUrl} onError={() => setFailedUrl(frame.imageUrl)} className="absolute max-w-none" style={{ width: `${100 / width}%`, height: `${100 / height}%`, left: `${-100 * x / width}%`, top: `${-100 * y / height}%` }} />
  </div>;
}
