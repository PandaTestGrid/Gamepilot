import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTargetScreenEditStore } from '@/stores/targetScreenEdit.store';
import { useScreenPortalHost } from '@/features/device/screen/screen-portal-host';
import { TargetTrackingPreview } from './config/TargetTrackingPreview';
import { TargetExclusionControls } from './config/TargetExclusionControls';
import { TargetTrackingSettings } from './config/TargetTrackingSettings';
import type { GroundSource, TargetThresholds } from '@/lib/rpc/nav-target';
import { TargetReferencePreview } from './config/TargetReferencePreview';
import { TargetAvoidanceControls } from './route/TargetAvoidanceControls';
import { TargetAvoidanceStatus } from './route/TargetAvoidanceStatus';
import { buildRouteFollow } from './route/route-follow-request';
import { loadGroundSource, saveGroundSource } from './route/ground-source-storage';
import { TargetDepthPanel } from './route/TargetDepthPanel';
import { TargetReferencePicker } from './config/TargetReferencePicker';
import { captureNavFrame, type NavCapture } from '@/lib/rpc/nav';
import type { NormRect } from '@/types';
import { useSessionStore } from '@/stores/session.store';
import { useGameProfileStore } from '@/stores/gameProfile.store';
import { defaultAvoidance, type AvoidanceConfig } from '../../lib/rpc/avoidance-types';
import type { DepthBackend } from '@/lib/rpc/depth';
import { TARGET_CONFIG_BUTTON as NAV_BUTTON, TARGET_CONFIG_FIELD as NAV_FIELD, TARGET_CONFIG_HEADER as NAV_INSPECTOR_HEADER, TARGET_CONFIG_DISCLOSURE as NAV_INSPECTOR_DISCLOSURE, TARGET_CONFIG_BODY as NAV_INSPECTOR_BODY } from './config/target-follow-config-style';
import { useTargetFollow } from './config/use-target-follow';
import { targetMappedControls } from './config/target-mapped-controls';
import { Crosshair, Focus, Radar, RefreshCw, Settings2, ChevronDown, Route, Square } from 'lucide-react';
import { TargetHeadingModule } from './config/TargetHeadingModule';
import type { PerceptionController } from '../perception/use-perception';

export function TargetFollowPane({ deviceId, active = true, onActiveChange, perception, onPickPerceptionRoi, depthHost }: { readonly deviceId: string; readonly active?: boolean; readonly onActiveChange?: (active: boolean) => void; readonly perception?: PerceptionController; readonly onPickPerceptionRoi?: () => void; readonly depthHost?: HTMLElement | null }) {
  const screenHost = useScreenPortalHost(active ? deviceId : null);
  const ready = useSessionStore(s => Boolean(s.ready[deviceId]));
  const frame = useSessionStore(s => s.frames[deviceId]);
  const frameUrl = frame?.imageUrl;
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 250); return () => window.clearInterval(timer); }, []);
  const profile = useGameProfileStore(s => s.profiles.find(p => p.id === s.activeId));
  const [referenceFrame, setReferenceFrame] = useState<NavCapture | null>(null);
  const [referenceImage, setReferenceImage] = useState('');

  const { joystick, camera, error: mappingError } = targetMappedControls(profile);
  const [target, setTarget] = useState<NormRect | null>(null);
  const [calibrated, setCalibrated] = useState(false);
  const [avoidance, setAvoidance] = useState(false);
  const [avoidanceConfig, setAvoidanceConfig] = useState<AvoidanceConfig>(defaultAvoidance);
  const [avoidanceConfigured, setAvoidanceConfigured] = useState(false);
  const [depthBackend, setDepthBackend] = useState<DepthBackend>('auto');
  // The character's feet, marked by the user in the depth preview. Never defaulted.
  const [feet, setFeet] = useState<readonly [number, number] | null>(null);
  const [groundSource, setGroundSource] = useState<GroundSource>(loadGroundSource);
  const updateAvoidanceConfig = useCallback((next: AvoidanceConfig) => {
    setAvoidanceConfig(next);
    setAvoidanceConfigured(true);
  }, []);
  const [maxSeconds, setMaxSeconds] = useState(60);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState('');
  const [excludeRegions, setExcludeRegions] = useState<readonly NormRect[]>([]);
  const [editingExclusions, setEditingExclusions] = useState(false);
  const editingScreen = Boolean(referenceFrame || perception?.editingFrame || editingExclusions || picking);
  const annotationOwnership = useRef<{ observed: PerceptionController['editingFrame']; owned: PerceptionController['editingFrame'] }>({ observed: null, owned: null });
  useEffect(() => {
    const editingFrame = perception?.editingFrame ?? null;
    if (annotationOwnership.current.observed === editingFrame) return;
    // The controller outlives this pane's activity; activation cannot claim a frame it did not start.
    annotationOwnership.current = { observed: editingFrame, owned: active ? editingFrame : null };
  }, [active, perception?.editingFrame]);
  useEffect(() => {
    if (!active || !ready || !screenHost || !editingScreen) return;
    return useTargetScreenEditStore.getState().setEditing(deviceId);
  }, [active, ready, screenHost, editingScreen, deviceId]);
  useEffect(() => {
    if (active && ready && screenHost || !editingScreen) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setReferenceFrame(null); setEditingExclusions(false); setPicking(false);
      if ((!active || !ready) && perception?.editingFrame && annotationOwnership.current.owned === perception.editingFrame) {
        annotationOwnership.current.owned = null;
        perception.cancelAnnotation();
      }
    });
    return () => { cancelled = true; };
  }, [active, ready, screenHost, perception, editingScreen]);
  const finishExclusions = useCallback(() => setEditingExclusions(false), [setEditingExclusions]);
  const [thresholds, setThresholds] = useState<TargetThresholds>({ minScore: .75, ambiguityMargin: .05 });
  const [runMode, setRunMode] = useState<'follow' | 'center' | 'monitor' | 'route'>('follow');
  const run = useTargetFollow(ready ? deviceId : null);
  useEffect(() => { onActiveChange?.(run.busy || Boolean(run.snapshot?.active)); }, [onActiveChange, run.busy, run.snapshot?.active]);
  useEffect(() => () => { onActiveChange?.(false); }, [onActiveChange]);
  const running = run.busy || Boolean(run.snapshot?.active);
  const monitoring = runMode === 'monitor' && running;
  const locked = running || editingExclusions || picking || Boolean(referenceFrame) || Boolean(perception?.editingFrame);
  const changeExclusions = (regions: readonly NormRect[]) => {
    setExcludeRegions(regions);
    if (run.snapshot?.active) void run.configure({ excludeRegions: regions });
  };
  const startCenter = (continuous: boolean) => {
    if (!target || !camera || !profile) return;
    setRunMode(continuous ? 'monitor' : 'center');
    void run.start({ deviceId, targetRoi: target, referenceImage, keyboardMapping: profile, ...thresholds, excludeRegions, centerOnly: true, continuousCenter: continuous, maxSeconds: continuous ? 3600 : 10 });
  };
  const pickEpoch = useRef({ value: 0 });
  useEffect(() => { const epoch = pickEpoch.current; return () => { epoch.value++; }; }, [active, screenHost, deviceId]);
  const pick = async () => {
    if (!active || !screenHost) return;
    const epoch = ++pickEpoch.current.value;
    setPicking(true); setError('');
    try { const captured = await captureNavFrame(deviceId); if (epoch === pickEpoch.current.value) setReferenceFrame(captured); }
    catch (e) { if (epoch === pickEpoch.current.value) setError(String(e)); }
    finally { if (epoch === pickEpoch.current.value) setPicking(false); }
  };
  const iconButton = `${NAV_BUTTON} inline-flex items-center justify-center gap-1.5`;
  const routeMissing = !ready ? '设备未连接' : mappingError ? mappingError : !calibrated ? '请确认控制方向' : !avoidanceConfigured ? '请先在深度预览中配置避障参数' : !feet ? '请先在深度预览中标记人物起点' : '';
  const routeRunning = running && runMode === 'route';
  const missing = !ready ? '设备未连接' : !target ? '未选择目标标记' : mappingError ? mappingError : !Number.isFinite(maxSeconds) || maxSeconds < 1 || maxSeconds > 3600 ? '时限须为1–3600秒' : !calibrated ? '请确认控制方向' : avoidance && !avoidanceConfigured ? '请先在深度预览中配置避障参数' : '';
  return <section aria-label="目标跟随" className="relative flex min-h-0 min-w-0 flex-1 text-badge">
    {active && ready && screenHost ? createPortal(<div aria-label="目标跟随画面" className={`absolute inset-0 flex min-h-0 min-w-0 flex-col ${referenceFrame ? 'pointer-events-auto bg-canvas' : perception?.editingFrame ? 'pointer-events-auto' : 'pointer-events-none'}`} onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onMouseUp={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
      {referenceFrame ? <TargetReferencePicker frame={referenceFrame} onCancel={() => setReferenceFrame(null)} onSelect={roi => { setTarget(roi); setReferenceImage(referenceFrame.image.startsWith('data:') ? referenceFrame.image : `data:image/png;base64,${referenceFrame.image}`); setReferenceFrame(null); setCalibrated(false); }} /> : frameUrl ? <TargetTrackingPreview overlayOnly resolution={frame?.resolution} image={frameUrl} excludeRegions={excludeRegions} editingExclusions={editingExclusions} onAddExclusion={region => { if (excludeRegions.length < 32) changeExclusions([...excludeRegions, region]); }} onCancelExclusion={finishExclusions} observation={run.snapshot?.observation} stale={Boolean(run.snapshot?.observation && (!run.snapshot.active || JSON.stringify(run.snapshot.observation.excludeRegions ?? []) !== JSON.stringify(excludeRegions) || !run.snapshot.observation.frameTs || now / 1000 - run.snapshot.observation.frameTs > .8 || (frame && (frame.resolution[0] !== run.snapshot.observation.frameWidth || frame.resolution[1] !== run.snapshot.observation.frameHeight))))} /> : null}
    </div>, screenHost) : null}
    <aside aria-label="目标跟随配置" className="flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-auto border-l border-line bg-canvas">
    <section aria-label="目标跟踪模块" className="flex flex-col border-b border-line">
    <header className={NAV_INSPECTOR_HEADER}><Crosshair size={16} className="shrink-0 text-dim" aria-hidden="true" /><h3 className="font-medium text-fg">目标跟踪</h3><span className="ml-auto text-dim">{monitoring ? '监控中' : running ? '执行中' : '待机'}</span></header>
    <div className="flex items-center gap-2 px-2 py-1.5">{target && referenceImage && !referenceFrame ? <div className="min-w-0 flex-1"><TargetReferencePreview image={referenceImage} roi={target} /></div> : null}<button type="button" title={target ? '重选目标标记' : '框选目标标记'} aria-label={target ? '重选目标标记' : '框选目标标记'} className={target ? `${NAV_BUTTON} flex size-6 shrink-0 items-center justify-center px-0` : iconButton} disabled={!ready || !screenHost || locked} onClick={() => void pick()}>{target ? <RefreshCw size={14} aria-hidden="true" /> : <><Crosshair size={14} aria-hidden="true" />框选目标标记</>}</button></div>
    <div className="flex flex-col items-start gap-1.5 px-2 pb-1.5"><button type="button" aria-pressed={runMode === 'center' && running} className={`${NAV_BUTTON} flex w-full items-center justify-center gap-2`} disabled={!(runMode === 'center' && running) && (!ready || locked || !target || !camera)} onClick={() => { if (runMode === 'center' && running) void run.stop(); else startCenter(false); }}>{runMode === 'center' && running ? <Square size={14} aria-hidden="true" /> : <Focus size={14} aria-hidden="true" />}{runMode === 'center' && running ? '停止居中' : '目标居中'}</button><button type="button" aria-pressed={monitoring} className={`${NAV_BUTTON} flex w-full items-center justify-center gap-2`} disabled={!monitoring && (!ready || locked || !target || !camera)} onClick={() => { if (monitoring) void run.stop(); else startCenter(true); }}>{monitoring ? <Square size={14} aria-hidden="true" /> : <Radar size={14} aria-hidden="true" />}{monitoring ? '停止监控' : '监控自动校正'}</button></div>
    {run.snapshot ? <output aria-label="目标跟随状态" className="px-2 pb-1.5 text-dim tabular-nums">{({ searching: '监控中 · 分数不足', ambiguous: '监控中 · 多个相似候选', centered: '持续居中 · 已居中', aligned: '已对齐', pulsing: '短促向前', verifying: '验证目标对齐', stale: '画面已过期', running: '跟随中', following: '跟随中', centering: '校正视角', route: '朝目标移动', avoiding: '避障中', awaiting_depth: '等待深度', stale_depth: '深度过期', rear_unobserved: '后方未观测', starting: '启动中', stopped: '已停止', lost: '目标丢失', timeout: '已到时限', blocked: '通道受阻', error: '执行失败' } as Record<string, string>)[run.snapshot.state] ?? run.snapshot.state}{run.snapshot.observation?.found ? ` · 匹配 ${run.snapshot.observation.score?.toFixed(2)}` : ''}</output> : null}
    {run.snapshot?.avoidance ? <TargetAvoidanceStatus report={run.snapshot.avoidance} /> : null}
    {error || run.error || run.snapshot?.error ? <p role="alert" className="px-2 pb-1.5 text-failed">{error || run.error || run.snapshot?.error}</p> : null}
    <details className="group border-t border-line" open={editingExclusions || undefined}><summary className={NAV_INSPECTOR_DISCLOSURE}><Settings2 size={14} aria-hidden="true" />识别设置<ChevronDown size={14} aria-hidden="true" className="ml-auto transition-transform group-open:rotate-180" /></summary><div className={NAV_INSPECTOR_BODY}>
    <TargetExclusionControls regions={excludeRegions} editing={editingExclusions} disabled={!ready || !screenHost || !frameUrl || run.busy || picking || Boolean(referenceFrame) || Boolean(perception?.editingFrame)} onToggle={() => setEditingExclusions(value => !value)} onRemove={index => changeExclusions(excludeRegions.filter((_, current) => current !== index))} onClear={() => changeExclusions([])} />
    <TargetTrackingSettings minScore={thresholds.minScore} ambiguityMargin={thresholds.ambiguityMargin} observation={run.snapshot?.observation} disabled={run.busy || picking || Boolean(referenceFrame) || Boolean(perception?.editingFrame)} onChange={next => { setThresholds(next); if (run.snapshot?.active) void run.configure(next); }} />
    </div></details>
    <details className="group border-t border-line"><summary className={NAV_INSPECTOR_DISCLOSURE}><Route size={14} aria-hidden="true" />移动跟随<ChevronDown size={14} aria-hidden="true" className="ml-auto transition-transform group-open:rotate-180" /></summary><div className={NAV_INSPECTOR_BODY}><div className="flex min-h-6 items-center justify-between gap-3"><span className="text-dim">键盘映射</span><span aria-label="当前键盘映射" className="truncate">{profile?.name ?? '未选择'}</span></div><label className="flex min-w-0 flex-col gap-1.5 text-dim">时限（秒）<input aria-label="目标跟随时限" className={`${NAV_FIELD} w-full`} type="number" min={1} max={3600} value={maxSeconds} disabled={locked} onChange={e => setMaxSeconds(Number(e.target.value))} /></label>
    <label className="flex min-h-6 items-center gap-2 text-dim"><input type="checkbox" checked={calibrated} disabled={locked || !joystick || !camera} onChange={e => setCalibrated(e.target.checked)} />已确认画面前向与摇杆方向</label>
    <label className="flex min-w-0 flex-col gap-1.5 text-dim">地面来源<select aria-label="地面来源" className={`${NAV_FIELD} w-full`} value={groundSource} disabled={locked} onChange={e => { const next = e.target.value as GroundSource; setGroundSource(next); saveGroundSource(next); }}><option value="segmentation">分割</option><option value="geometry">几何</option><option value="fused">融合</option></select></label>
    {!run.busy && !run.snapshot?.active && missing ? <div role="status" className="flex items-center gap-2 text-dim"><span>{missing}</span></div> : null}
    <div className="flex flex-wrap gap-2 pt-1"><button type="button" className={`${iconButton} w-full`} disabled={!ready || locked || !target || !joystick || !camera || !calibrated || (avoidance && !avoidanceConfigured) || !Number.isFinite(maxSeconds) || maxSeconds < 1 || maxSeconds > 3600} onClick={() => { if (target && joystick && camera && profile) { setRunMode('follow'); void run.start({ deviceId, targetRoi: target, referenceImage, keyboardMapping: profile, ...thresholds, excludeRegions, calibrated: true, maxSeconds, ...(avoidance ? { avoidance: { backend: depthBackend, config: avoidanceConfig } } : {}) }); } }}><Route size={14} aria-hidden="true" />开始目标跟随</button>
    <button type="button" className={`${iconButton} w-full`} disabled={!ready || locked || !joystick || !camera || !calibrated || !avoidanceConfigured || !feet || !Number.isFinite(maxSeconds) || maxSeconds < 1 || maxSeconds > 3600} onClick={() => {
      if (!joystick || !camera || !profile || !avoidanceConfigured) return;
      // Read the saved segmentation config now: it can change in its own panel at any time.
      const built = buildRouteFollow(deviceId, feet, groundSource);
      if ('error' in built) { setError(built.error); return; }
      setError(''); setRunMode('route');
      void run.start({ deviceId, forwardOnly: true, keyboardMapping: profile, calibrated: true, maxSeconds, avoidance: { backend: depthBackend, config: avoidanceConfig }, routeFollow: built.routeFollow });
    }}><Route size={14} aria-hidden="true" />沿路线前进</button>
    {!running && routeMissing ? <p aria-label="沿路线前进条件" className="w-full text-dim">{routeMissing}</p> : null}</div>
    </div></details>
    {running && runMode === 'follow' ? <button type="button" className={`${iconButton} w-full`} onClick={() => void run.stop()}><Square size={14} aria-hidden="true" />停止跟随（Esc）</button> : null}
    </section>
    <TargetHeadingModule perception={perception} ready={ready} active={active} onPickRoi={onPickPerceptionRoi} editingBlocked={picking || Boolean(referenceFrame) || editingExclusions} />
    <TargetAvoidanceControls enabled={avoidance} locked={running} onEnabledChange={setAvoidance} />
    </aside>
    {depthHost !== null ? (() => {
      const panel = <TargetDepthPanel deviceId={deviceId} active={active} disabled={!ready || picking || Boolean(referenceFrame) || Boolean(perception?.editingFrame) || editingExclusions} avoidanceConfig={avoidanceConfig} onAvoidanceConfigChange={updateAvoidanceConfig} backend={depthBackend} onBackendChange={setDepthBackend} feetMarker={feet} onFeetChange={setFeet} groundSource={groundSource} engine={routeRunning ? run.snapshot?.route ?? null : undefined} />;
      return depthHost ? createPortal(panel, depthHost) : panel;
    })() : null}
  </section>;
}
