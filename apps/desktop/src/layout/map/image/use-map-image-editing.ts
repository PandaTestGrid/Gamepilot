import { confirmAction } from '@/components/ConfirmAction';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { messageOf } from '@/lib/errors';
import { exportNavImage, renderNavImage, type ImageEdits } from '@/lib/rpc/nav-image';
import { rpc } from '@/lib/rpc/transport';
import { saveImagePath } from '@/lib/window/native-save-dialog';
import type { ImageAction } from './ImageActionToolbar';

interface Options {
  readonly mapId: string | null;
  readonly name: string;
  readonly width: number;
  readonly height: number;
}
type Preview = { image: string; width: number; height: number };
function initialState(mapId: string | null) {
  return {
    mapId, preview: null as Preview | null, past: [] as ImageEdits[], edits: {} as ImageEdits,
    future: [] as ImageEdits[], busy: false, rendering: Boolean(mapId), error: '',
    cropOpen: false, crop: ['', '', '', ''], text: '', ocrPending: false,
  };
}
type State = ReturnType<typeof initialState>;

/** Image commands only; the owning workspace keeps its existing MapCanvas. */
export function useMapImageEditing({ mapId, name, width, height }: Options) {
  const [state, setState] = useState(() => initialState(mapId));
  // Reset the entire history before rendering a different map (including null).
  if (state.mapId !== mapId) setState(initialState(mapId));
  const current = state.mapId === mapId ? state : initialState(mapId);
  const scope = useRef(0);
  const previewRevision = useRef(0);
  const operation = useRef(0);
  const lock = useRef(false);
  const ocrJob = useRef<string | null>(null);
  const ocrTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const resumePoll = useRef<(() => void) | null>(null);
  const update = (patch: Partial<State>): void => {
    setState(value => value.mapId === mapId ? { ...value, ...patch } : value);
  };
  const stopJob = (): void => {
    clearTimeout(ocrTimer.current);
    resumePoll.current?.();
    resumePoll.current = null;
    const id = ocrJob.current;
    ocrJob.current = null;
    if (id) void rpc('nav.image.ocr.cancel', { jobId: id }).catch(() => undefined);
  };
  useLayoutEffect(() => {
    scope.current++;
    lock.current = false;
    return () => {
      // These are request-generation counters, not DOM refs: invalidate the latest work.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      scope.current++;
      // eslint-disable-next-line react-hooks/exhaustive-deps
      operation.current++;
      // eslint-disable-next-line react-hooks/exhaustive-deps
      previewRevision.current++;
      lock.current = false;
      clearTimeout(ocrTimer.current);
      resumePoll.current?.();
      resumePoll.current = null;
      const id = ocrJob.current;
      ocrJob.current = null;
      if (id) void rpc('nav.image.ocr.cancel', { jobId: id }).catch(() => undefined);
    };
  }, [mapId]);

  const edits = current.edits;
  useEffect(() => {
    if (!mapId) return;
    const generation = scope.current;
    const revision = ++previewRevision.current;
    let active = true;
    const valid = (): boolean => active && generation === scope.current && revision === previewRevision.current;
    // A new edit invalidates OCR results derived from the previous pixels.
    operation.current++;
    lock.current = false;
    clearTimeout(ocrTimer.current);
    resumePoll.current?.();
    resumePoll.current = null;
    const id = ocrJob.current;
    ocrJob.current = null;
    if (id) void rpc('nav.image.ocr.cancel', { jobId: id }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState(value => value.mapId === mapId ? { ...value, rendering: true, error: '', text: '', busy: false, ocrPending: false } : value);
    const timer = setTimeout(() => {
      void renderNavImage(mapId, edits).then(preview => {
        if (valid()) setState(value => value.mapId === mapId ? { ...value, preview } : value);
      }).catch(cause => {
        if (valid()) setState(value => value.mapId === mapId ? { ...value, error: messageOf(cause) } : value);
      }).finally(() => {
        if (valid()) setState(value => value.mapId === mapId ? { ...value, rendering: false } : value);
      });
    }, 150);
    return () => { active = false; clearTimeout(timer); };
  }, [mapId, edits]);

  const cancelOcr = (): void => {
    if (!current.ocrPending) return;
    operation.current++;
    stopJob();
    lock.current = false;
    update({ busy: false, ocrPending: false });
  };
  const commit = (next: ImageEdits): void => {
    if (!mapId || lock.current) return;
    setState(value => value.mapId !== mapId || JSON.stringify(next) === JSON.stringify(value.edits) ? value : {
      ...value, past: [...value.past, value.edits].slice(-50), edits: next, future: [], rendering: true,
    });
  };
  const run = async (task: (valid: () => boolean) => Promise<void>): Promise<void> => {
    if (!mapId || lock.current || current.rendering) return;
    const generation = scope.current;
    const token = ++operation.current;
    const valid = (): boolean => generation === scope.current && token === operation.current;
    lock.current = true;
    update({ busy: true, error: '' });
    try { await task(valid); }
    catch (cause) { if (valid()) update({ error: messageOf(cause) }); }
    finally {
      if (valid()) { lock.current = false; update({ busy: false, ocrPending: false }); }
    }
  };
  const ocr = (): Promise<void> => run(async valid => {
    update({ ocrPending: true });
    const started = await rpc<{ accepted: boolean; jobId: string }>('nav.image.ocr', { id: mapId, edits });
    if (!valid()) {
      if (started.jobId) void rpc('nav.image.ocr.cancel', { jobId: started.jobId }).catch(() => undefined);
      return;
    }
    if (!started.accepted) throw new Error('OCR 未启动');
    ocrJob.current = started.jobId;
    try {
      while (valid()) {
        const result = await rpc<{ state: string; result?: { text?: string; error?: string } }>('nav.image.ocr.status', { jobId: started.jobId });
        if (!valid()) return;
        if (result.state !== 'pending') {
          update({ text: result.result?.text ?? '', error: result.result?.error ?? '' });
          return;
        }
        await new Promise<void>(resolve => {
          resumePoll.current = resolve;
          ocrTimer.current = setTimeout(() => { resumePoll.current = null; resolve(); }, 400);
        });
      }
    } finally { if (valid()) ocrJob.current = null; }
  });
  const applyCrop = (): void => {
    const values = current.crop.map(value => value.trim() ? Number(value) : NaN);
    const [x, y, w, h] = values as [number, number, number, number];
    if (values.length !== 4 || !values.every(Number.isSafeInteger) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > width || y + h > height) {
      update({ error: '裁剪范围须为原图内的整数像素' });
      return;
    }
    commit({ ...edits, crop: [x, y, w, h] });
    update({ error: '' });
  };
  const exportImage = (): Promise<void> => run(async valid => {
    if (!mapId) return;
    const path = await saveImagePath(name, 'png');
    if (!valid()) return;
    if (path.kind === 'unavailable') throw new Error(`保存对话框不可用：${path.reason}`);
    if (path.kind === 'picked' && (await confirmAction({ title: '确认导出图片？', message: '确认导出到此路径？已有文件将被替换。', confirmLabel: '导出' })) && valid()) {
      await exportNavImage(mapId, edits, 'png', path.path);
    }
  });
  const action = (next: ImageAction): void => {
    if (!mapId || current.busy || current.rendering) return;
    if (next === 'undo' || next === 'redo') {
      setState(value => {
        if (value.mapId !== mapId) return value;
        if (next === 'undo' && value.past.length) return { ...value, past: value.past.slice(0, -1), edits: value.past[value.past.length - 1]!, future: [value.edits, ...value.future], rendering: true };
        if (next === 'redo' && value.future.length) return { ...value, past: [...value.past, value.edits].slice(-50), edits: value.future[0]!, future: value.future.slice(1), rendering: true };
        return value;
      });
    } else if (next === 'reset') commit({});
    else if (next === 'rotate') commit({ ...edits, rotate: ((edits.rotate ?? 0) + 90) % 360 });
    else if (next === 'flipX' || next === 'flipY') commit({ ...edits, [next]: !edits[next] });
    else if (next === 'crop') update({ cropOpen: !current.cropOpen });
    else if (next === 'ocr') void ocr();
    else if (next === 'export') void exportImage();
  };
  return {
    ...current, dirty: Object.keys(edits).length > 0, disabled: !mapId || current.busy || current.rendering,
    canUndo: current.past.length > 0, canRedo: current.future.length > 0,
    commit, action, applyCrop, cancelOcr, exportImage,
    setError: (error: string) => update({ error }),
    setCropOpen: (cropOpen: boolean) => update({ cropOpen }),
    setCrop: (crop: string[] | ((previous: string[]) => string[])) => setState(value => value.mapId === mapId ? { ...value, crop: typeof crop === 'function' ? crop(value.crop) : crop } : value),
  };
}
export type MapImageEditingController = ReturnType<typeof useMapImageEditing>;
