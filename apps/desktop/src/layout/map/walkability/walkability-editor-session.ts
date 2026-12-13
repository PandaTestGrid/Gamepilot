import { useCallback, useEffect, useRef, useState } from 'react';
import { messageOf } from '@/lib/errors';
import { loadWalkability, previewWalkability, saveWalkability, type WalkabilityDraft, type WalkabilitySnapshot } from '@/lib/rpc/nav-walkability';
import { draftLimit, EMPTY_WALKABILITY_DRAFT } from './walkability-editor-logic';

export const WALKABILITY_AUTOSAVE_DELAY = 600;
const sameCandidate = (a: WalkabilityDraft, b: WalkabilityDraft) => JSON.stringify(a.candidate) === JSON.stringify(b.candidate);
const hasPrefix = (a: WalkabilityDraft, b: WalkabilityDraft) => a.operations.length >= b.operations.length && b.operations.every((operation, index) => operation === a.operations[index]);
/** Drafts are relative to the persisted mask, not complete replaceable snapshots. */
function rebase(draft: WalkabilityDraft, saved: WalkabilityDraft): WalkabilityDraft {
  return { ...(sameCandidate(draft, saved) ? {} : draft.candidate ? { candidate: draft.candidate } : {}), operations: draft.operations.slice(saved.operations.length) };
}

export function useWalkabilitySession(mapId: string, onSaved: (id: string) => void | Promise<void>) {
  const [base, setBase] = useState<WalkabilitySnapshot | null>(null);
  const [preview, setPreview] = useState<WalkabilitySnapshot | null>(null);
  const [history, setHistory] = useState<readonly WalkabilityDraft[]>([EMPTY_WALKABILITY_DRAFT]);
  const [index, setIndex] = useState(0);
  const [pending, setPendingState] = useState<WalkabilityDraft | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [rendering, setRendering] = useState(false);
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const [ready, setReady] = useState<WalkabilityDraft | null>(null);
  const alive = useRef(false);
  const version = useRef(0);
  const model = useRef({ base: null as WalkabilitySnapshot | null, history: [EMPTY_WALKABILITY_DRAFT] as readonly WalkabilityDraft[], index: 0, pending: null as WalkabilityDraft | null });
  const callback = useRef(onSaved);
  useEffect(() => { callback.current = onSaved; }, [onSaved]);
  const [undoFloor, setUndoFloor] = useState(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const flushing = useRef<Promise<boolean> | null>(null);
  const flightIndex = useRef<number | null>(null);
  const failed = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const enqueue = useCallback(<T,>(operation: () => Promise<T>): Promise<T> => {
    const flight = queue.current.then(operation, operation);
    queue.current = flight.catch(() => undefined);
    return flight;
  }, []);
  const updateHistory = useCallback((items: readonly WalkabilityDraft[], position: number) => {
    model.current.history = items; model.current.index = position;
    version.current++; setHistory(items); setIndex(position);
  }, []);
  const setPending = useCallback((next: WalkabilityDraft | null) => {
    model.current.pending = next; version.current++; setPendingState(next);
  }, []);
  useEffect(() => {
    alive.current = true;
    let active = true;
    void enqueue(() => loadWalkability(mapId)).then(result => {
      if (!active) return;
      model.current.base = result; setBase(result); setPreview(result); setReady(EMPTY_WALKABILITY_DRAFT); setError(''); setLoading(false);
    }).catch(cause => { if (active) { setError(messageOf(cause)); setLoading(false); } });
    return () => { active = false; alive.current = false; if (timer.current) clearTimeout(timer.current); };
  }, [mapId, retry, enqueue]);
  const draft = history[index]!;
  const target = pending ?? draft;
  useEffect(() => {
    if (!base) return;
    let cancelled = false;
    const request = version.current;
    const timeout = setTimeout(() => {
      setRendering(true);
      void enqueue(async () => {
        if (cancelled || request !== version.current) return;
        const currentBase = model.current.base;
        if (!currentBase) return;
        const result = await previewWalkability(mapId, currentBase.revision, target);
        if (!cancelled && alive.current && request === version.current) { setPreview(result); setReady(target); if (!failed.current) setError(''); }
      }).catch(cause => { if (!cancelled && alive.current && request === version.current) setError(messageOf(cause)); })
        .finally(() => { if (!cancelled && alive.current) setRendering(false); });
    }, 100);
    return () => { cancelled = true; clearTimeout(timeout); };
  }, [base, target, mapId, enqueue]);
  const save = useCallback((): Promise<boolean> => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (flushing.current) return flushing.current;
    const flush = async () => {
      if (!model.current.base || model.current.pending) return false;
      setSaving(true); failed.current = false; setError('');
      try {
        while (alive.current && model.current.index > 0 && !model.current.pending) {
          const current = model.current;
          const snapshot = current.history[current.index]!;
          const expected = current.base!.revision;
          flightIndex.current = current.index; setUndoFloor(current.index);
          const result = await enqueue(() => saveWalkability(mapId, expected, snapshot));
          if (!alive.current) return false;
          const latest = model.current;
          // The saved checkpoint is an undo boundary: the engine has no full-mask replacement API.
          const tail = latest.history.slice(flightIndex.current + 1);
          if (!tail.every(item => hasPrefix(item, snapshot))) throw new Error('编辑历史与已保存通行区域不一致，请重新加载');
          const position = Math.max(0, latest.index - flightIndex.current);
          const items = [EMPTY_WALKABILITY_DRAFT, ...tail.map(item => rebase(item, snapshot))];
          latest.base = result; setBase(result);
          if (position === 0 && !latest.pending) { setPreview(result); setReady(EMPTY_WALKABILITY_DRAFT); }
          updateHistory(items, position);
          if (latest.pending) setPending(rebase(latest.pending, snapshot));
          flightIndex.current = null; setUndoFloor(0);
          // Persist success is independent of optional route invalidation callbacks.
          try { await callback.current(mapId); } catch { /* persistence already succeeded */ }
        }
        return !model.current.pending && model.current.index === 0;
      } catch (cause) { failed.current = true; if (alive.current) setError(messageOf(cause)); return false; }
      finally { flightIndex.current = null; if (alive.current) { setSaving(false); setUndoFloor(0); } }
    };
    const promise = flush().finally(() => { if (flushing.current === promise) flushing.current = null; });
    flushing.current = promise;
    return promise;
  }, [enqueue, mapId, setPending, updateHistory]);
  useEffect(() => {
    if (!base || index === 0 || pending || failed.current || flushing.current) return;
    timer.current = setTimeout(() => { timer.current = null; void save(); }, WALKABILITY_AUTOSAVE_DELAY);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [base, draft, index, pending, save]);
  const commit = useCallback((next: WalkabilityDraft) => {
    const invalid = draftLimit(next);
    if (invalid) { setError(invalid); return; }
    failed.current = false;
    const current = model.current;
    updateHistory([...current.history.slice(0, current.index + 1), next], current.index + 1);
    setPending(null);
  }, [updateHistory, setPending]);
  const processDraft = async (next: WalkabilityDraft, signal?: AbortSignal) => {
    if (!model.current.base || model.current.pending) throw new Error('当前编辑器不可处理');
    const invalid = draftLimit(next); if (invalid) throw new Error(invalid);
    const request = version.current;
    const result = await enqueue(() => previewWalkability(mapId, model.current.base!.revision, next));
    if (signal?.aborted) throw new DOMException('处理已取消', 'AbortError');
    if (!alive.current || request !== version.current) throw new Error('编辑状态已变化，处理已取消');
    commit(next); setPreview(result); setReady(next); return result;
  };
  const undo = () => {
    const current = model.current;
    const floor = flightIndex.current ?? 0;
    if (current.index <= floor) return;
    failed.current = false; setPending(null); updateHistory(current.history, current.index - 1);
  };
  const redo = () => {
    const current = model.current;
    if (current.index >= current.history.length - 1) return;
    failed.current = false; setPending(null); updateHistory(current.history, current.index + 1);
  };
  const optimisticOperations = ready && sameCandidate(target, ready) && hasPrefix(target, ready) ? target.operations.slice(ready.operations.length) : target.operations;
  return { base, preview, draft, pending, error, loading, saving, commit, processDraft, setPending, save,
    optimisticOperations, busy: loading || rendering || (!!base && ready !== target),
    dirty: index > 0 || pending !== null, canUndo: index > undoFloor, canRedo: index < history.length - 1,
    undo, redo, reload: () => { setLoading(true); failed.current = false; setRetry(value => value + 1); },
  };
}
