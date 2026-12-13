import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { captureNavFrame } from '@/lib/rpc/nav';
import { loadNavPerception, observeNavPerception, saveNavPerception, type PerceptionObservation, type PerceptionProfile, type PerceptionSampleDraft } from '@/lib/rpc/nav-perception';
import type { NormRect } from '@/types';
import { freezeCapturedFrame } from './frozen-frame';

export interface AnnotationFrame { readonly image: string; readonly width: number; readonly height: number; readonly targetId: string }
interface Options { readonly mapId: string | null; readonly deviceId: string | null; readonly connected: boolean; readonly scope?: 'map' | 'device' }
interface State {
  profile: PerceptionProfile | null; loading: boolean; saving: boolean; dirty: boolean;
  error: string | null; observation: PerceptionObservation | null; live: boolean;
  observing: boolean; capturing: boolean; editingFrame: AnnotationFrame | null;
}
const initial = (): State => ({ profile: null, loading: false, saving: false, dirty: false, error: null, observation: null, live: false, observing: false, capturing: false, editingFrame: null });
const message = (error: unknown): string => error instanceof Error ? error.message : String(error);
const uuid = (): string => crypto.randomUUID();
export function perceptionDetectionReason(state: Pick<State, 'profile' | 'loading' | 'saving' | 'editingFrame'> & { readonly capturing?: boolean }, connected: boolean): string | null {
  if (!connected) return '设备未连接';
  if (state.loading) return '资料加载中';
  if (state.saving) return '资料保存中';
  if (!state.profile) return '未加载检测资料';
  if (state.capturing) return '正在截取箭头';
  if (state.editingFrame) return '请先完成方向标记';
  if (!state.profile.roi) return '请先框选箭头区域';
  if (!state.profile.targets.find(target => target.id === state.profile?.activeTargetId)?.samples.length) return '请先截取并标记箭头';
  return null;
}

/** Owns persisted revisions and all frame/request lifetimes; never submits optimistic data to observe. */
export function usePerception({ mapId, deviceId, connected, scope = 'map' }: Options) {
  const scopeKey = JSON.stringify(scope === 'device' ? ['device', deviceId] : ['map', mapId]);
  const profileScope = scope === 'device' ? (deviceId ? { deviceId } : null) : mapId;
  const key = JSON.stringify([scopeKey, deviceId, connected]);
  const [rendered, setRendered] = useState<{ key: string; state: State }>(() => ({ key, state: initial() }));
  const identity = useMemo(() => ({ scopeKey }), [scopeKey]);
  const activeIdentity = useRef(identity);
  const session = useRef({ scopeKey, key: '', state: initial(), epoch: 0, edits: 0, load: 0, alive: true });
  const observeLock = useRef(false);
  const current = () => activeIdentity.current === identity && session.current.alive;
  useLayoutEffect(() => {
    activeIdentity.current = identity;
    if (session.current.scopeKey !== scopeKey) session.current = { scopeKey, key, state: initial(), epoch: session.current.epoch + 1, edits: 0, load: 0, alive: true };
    session.current.key = key;
    session.current.epoch++;
    session.current.state = { ...session.current.state, live: false, observing: false, observation: null, editingFrame: null };
    // Context invalidation must be committed before the next paint.
    setRendered({ key: session.current.key, state: session.current.state });
  }, [key, scopeKey, identity]);
  const update = (patch: Partial<State>) => {
    if (!current()) return;
    session.current.state = { ...session.current.state, ...patch };
    setRendered({ key: session.current.key, state: session.current.state });
  };
  const cancelLive = () => { session.current.epoch++; update({ live: false, observing: false, capturing: false }); };
  const reload = async (): Promise<void> => {
    if (!profileScope || session.current.state.saving) return;
    cancelLive();
    const request = ++session.current.load;
    const edits = session.current.edits;
    update({ loading: true, error: null, observation: null, editingFrame: null });
    try {
      const { profile } = await loadNavPerception(profileScope);
      if (!current() || request !== session.current.load || edits !== session.current.edits) return;
      update({ profile, dirty: false });
    } catch (error) {
      if (current() && request === session.current.load) update({ error: message(error) });
    } finally {
      if (current() && request === session.current.load) update({ loading: false });
    }
  };
  useEffect(() => {
    session.current.alive = true;
    // Initial RPC load synchronizes the map's persisted profile.
    void reload();
    return () => { session.current.alive = false; session.current.epoch++; session.current.load++; };
    // Each context gets exactly one load; actions use its synchronous ref state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey]);

  const mutate = (change: (profile: PerceptionProfile) => PerceptionProfile) => {
    const profile = session.current.state.profile;
    if (!profile || session.current.state.loading) return;
    const next = change(profile);
    if (next === profile) return;
    session.current.epoch++; session.current.edits++;
    update({ profile: next, dirty: true, live: false, observation: null, observing: false, capturing: false, editingFrame: null });
  };
  const save = async (): Promise<boolean> => {
    const { profile, loading, saving } = session.current.state;
    if (!profileScope || !profile || loading || saving) return false;
    if (!session.current.state.dirty) return true;
    cancelLive();
    const edits = session.current.edits;
    const contextKey = session.current.key;
    update({ saving: true, error: null, observation: null });
    try {
      const response = await saveNavPerception(profileScope, profile.revision, profile);
      if (!current()) return false;
      // Edits made during save remain dirty, but use the newly persisted CAS revision.
      update({ profile: edits === session.current.edits ? response.profile : { ...session.current.state.profile!, revision: response.profile.revision }, dirty: edits !== session.current.edits });
      return session.current.key === contextKey && edits === session.current.edits;
    } catch (error) {
      update({ error: message(error), dirty: true });
      return false;
    } finally { update({ saving: false }); }
  };
  const detect = async (): Promise<void> => {
    const { profile, dirty } = session.current.state;
    if (!profileScope || !deviceId || !profile || perceptionDetectionReason(session.current.state, connected) || dirty || observeLock.current) return;
    const epoch = session.current.epoch;
    observeLock.current = true;
    // Pending inference is not a lost target: replace complete snapshot/result pairs only.
    update({ observing: true, error: null });
    try {
      const result = await observeNavPerception(profileScope, { deviceId });
      if (!current() || epoch !== session.current.epoch) return;
      if ((scope === 'device' ? result.mapId !== null || result.deviceId !== deviceId : result.mapId !== mapId) || result.profileRevision !== profile.revision || result.targetId !== profile.activeTargetId) {
        update({ error: '检测资料版本已失效', live: false });
        return;
      }
      update({ observation: result });
    } catch (error) {
      if (current() && epoch === session.current.epoch) update({ error: message(error), live: false });
    } finally {
      observeLock.current = false;
      if (current() && epoch === session.current.epoch) update({ observing: false });
    }
  };
  useEffect(() => {
    if (!rendered.state.live || rendered.key !== key) return;
    // A bounded timer schedules work; the shared lock serializes even across contexts.
    const timer = setInterval(() => { if (session.current.state.live) void detect(); }, 500);
    // Start the external observation stream immediately, then poll serially.
    void detect();
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, rendered.key, rendered.state.live]);
  const toggleLive = () => {
    if (session.current.state.live) { cancelLive(); return; }
    const s = session.current.state;
    if (!deviceId || perceptionDetectionReason(s, connected) || s.dirty) return;
    update({ live: true });
  };
  const prepareDetection = async (live: boolean): Promise<void> => {
    if (live && session.current.state.live) { cancelLive(); return; }
    if (!current() || !profileScope || !deviceId || perceptionDetectionReason(session.current.state, connected) || observeLock.current) return;
    const contextKey = session.current.key;
    const edits = session.current.edits;
    // Saving cancels earlier inference and advances epoch once; later cancellations invalidate this intent.
    const epoch = session.current.epoch + (session.current.state.dirty ? 1 : 0);
    if (session.current.state.dirty && !(await save())) return;
    if (!current() || session.current.key !== contextKey || session.current.edits !== edits || session.current.epoch !== epoch || perceptionDetectionReason(session.current.state, connected)) return;
    if (live) toggleLive(); else await detect();
  };
  const beginAnnotation = async (): Promise<AnnotationFrame | null> => {
    const profile = session.current.state.profile;
    if (!connected || !deviceId || !profile?.activeTargetId || !profile.roi || session.current.state.loading || session.current.state.saving || session.current.state.capturing) return null;
    cancelLive();
    const epoch = session.current.epoch;
    update({ error: null, observation: null, editingFrame: null, capturing: true });
    try {
      const captured = await captureNavFrame(deviceId, profile.roi);
      if (!current() || epoch !== session.current.epoch) return null;
      if (captured.width > 2048 || captured.height > 2048 || captured.width * captured.height > 1024 * 1024) throw new Error('标注区域过大：最长边2048像素，总像素不超过1Mi；请重新框选');
      const shot = await freezeCapturedFrame(captured);
      if (!current() || epoch !== session.current.epoch) return null;
      const frame = { image: shot.image, width: shot.width, height: shot.height, targetId: profile.activeTargetId };
      update({ editingFrame: frame });
      return frame;
    } catch (error) { if (current() && epoch === session.current.epoch) update({ error: message(error) }); return null; }
    finally { if (current() && epoch === session.current.epoch) update({ capturing: false }); }
  };
  const beginArrowReference = async (): Promise<AnnotationFrame | null> => {
    const profile = session.current.state.profile;
    if (!connected || !deviceId || !profile?.roi || session.current.state.loading || session.current.state.saving || session.current.state.capturing) return null;
    const populated = profile.targets.filter((target) => target.samples.length > 0);
    const target = profile.targets.find((candidate) => candidate.id === profile.activeTargetId)
      ?? (populated.length === 1 ? populated[0] : undefined);
    const targetId = target?.id ?? uuid();
    if (profile.activeTargetId !== targetId) mutate((p) => ({
      ...p, activeTargetId: targetId,
      targets: target ? p.targets : [...p.targets, { id: targetId, name: '箭头', samples: [] }],
    }));
    // Mutate synchronously first; the capture then owns the new epoch and target.
    return beginAnnotation();
  };
  const setRoi = (roi: NormRect | null): void => mutate((p) => JSON.stringify(p.roi) === JSON.stringify(roi) ? p : ({
    ...p, roi, targets: p.targets.map((target) => target.id === p.activeTargetId ? { ...target, samples: [] } : target),
  }));
  const replaceArrowReference = (targetId: string, draft: PerceptionSampleDraft): void => mutate((p) => !p.targets.some((t) => t.id === targetId) ? p : ({
    ...p, activeTargetId: targetId, targets: p.targets.map((t) => t.id === targetId ? { ...t, samples: [{ ...draft, id: uuid() }] } : t),
  }));
  const setRoiAndCapture = async (roi: NormRect): Promise<AnnotationFrame | null> => {
    if (!current() || !connected || !deviceId || session.current.state.loading || session.current.state.saving || session.current.state.capturing) return null;
    setRoi(roi);
    return beginArrowReference();
  };
  const completeArrowReference = async (targetId: string, draft: PerceptionSampleDraft): Promise<boolean> => {
    const frame = session.current.state.editingFrame;
    const imageKey = (image: string): string => image.startsWith('data:') ? image.slice(image.indexOf(',') + 1) : image;
    if (!current() || !frame || frame.targetId !== targetId || session.current.state.saving || draft.width !== frame.width || draft.height !== frame.height || imageKey(draft.image) !== imageKey(frame.image)) return false;
    replaceArrowReference(targetId, draft);
    return save();
  };
  const completeAndTestArrowReference = async (targetId: string, draft: PerceptionSampleDraft): Promise<boolean> => {
    const contextKey = session.current.key;
    // Reference replacement advances epoch once; CAS save cancels prior inference once.
    const edits = session.current.edits + 1;
    const epoch = session.current.epoch + 2;
    if (!(await completeArrowReference(targetId, draft))) return false;
    if (!current() || session.current.key !== contextKey || session.current.edits !== edits || session.current.epoch !== epoch || session.current.state.dirty || perceptionDetectionReason(session.current.state, connected)) return false;
    await detect();
    return current() && session.current.key === contextKey && session.current.edits === edits && session.current.epoch === epoch && !session.current.state.error;
  };
  const state = rendered.key === key ? rendered.state : initial();
  return {
    ...state, save, reload, detect, toggleLive, cancelLive, beginAnnotation, beginArrowReference, setRoiAndCapture, completeArrowReference, completeAndTestArrowReference,
    prepareAndDetect: () => prepareDetection(false),
    prepareAndToggleLive: () => prepareDetection(true),
    replaceArrowReference,
    cancelAnnotation: () => { session.current.epoch++; update({ editingFrame: null, capturing: false }); },
    setRoi,
    createTarget: (name: string): string => {
      const id = uuid();
      if (name.trim()) mutate((p) => ({ ...p, targets: [...p.targets, { id, name: name.trim(), samples: [] }] }));
      return id;
    },
    renameTarget: (id: string, name: string) => { if (name.trim()) mutate((p) => ({ ...p, targets: p.targets.map((t) => t.id === id ? { ...t, name: name.trim() } : t) })); },
    selectTarget: (id: string | null) => mutate((p) => id !== null && !p.targets.some((t) => t.id === id) ? p : { ...p, activeTargetId: id }),
    removeTarget: (id: string): boolean => {
      const target = session.current.state.profile?.targets.find((t) => t.id === id);
      if (!target || target.samples.length) return false;
      mutate((p) => ({ ...p, targets: p.targets.filter((t) => t.id !== id), activeTargetId: p.activeTargetId === id ? null : p.activeTargetId }));
      return true;
    },
    addSample: (targetId: string, draft: PerceptionSampleDraft) => mutate((p) => ({ ...p, targets: p.targets.map((t) => t.id === targetId ? { ...t, samples: [...t.samples, { ...draft, id: uuid() }] } : t) })),
    removeSample: (targetId: string, id: string) => mutate((p) => ({ ...p, targets: p.targets.map((t) => t.id === targetId ? { ...t, samples: t.samples.filter((s) => s.id !== id) } : t) })),
  };
}
export type PerceptionController = ReturnType<typeof usePerception>;
