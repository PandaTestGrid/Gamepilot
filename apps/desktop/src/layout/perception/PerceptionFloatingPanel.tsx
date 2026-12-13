import type { ReactNode } from 'react';
import { ScanLine } from 'lucide-react';
import { PERCEPTION_REASON } from './perception-reason';
import { confirmAction } from '@/components/ConfirmAction';
import { useNavigationStore } from '@/stores/navigation.store';
import { FOLLOW_BUTTON, FOLLOW_CHECKBOX } from '../nav-common/follow-panel-style';
import { ArrowSetupEditor } from './ArrowSetupEditor';
import { perceptionDetectionReason, type PerceptionController } from './use-perception';

const source = (image: string): string => image.startsWith('data:') ? image : `data:image/png;base64,${image}`;
export function PerceptionFloatingPanel({ perception: p, connected, onPickRoi }: { readonly perception: PerceptionController; readonly connected: boolean; readonly onPickRoi: () => void }): ReactNode {
  const picking = useNavigationStore(state => state.roiPickActive);
  const reference = p.profile?.targets.find(t => t.id === p.profile?.activeTargetId)?.samples.at(-1);
  const frame = p.observation ?? reference;
  const busy = p.loading || p.saving || p.capturing;
  const reason = perceptionDetectionReason(p, connected);
  const selected = !p.dirty && !p.error && connected && p.observation?.status === 'matched' ? p.observation.selected : null;
  const setup = (): void => {
    if (picking) { useNavigationStore.getState().cancelRoiPick(); return; }
    p.cancelLive(); p.cancelAnnotation();
    if (!reference && p.profile?.roi) void p.beginArrowReference(); else onPickRoi();
  };
  const retry = (): void => {
    if (!p.profile) void p.reload(); else if (p.dirty && reference) void p.save(); else if (!reference && p.profile.roi) void p.beginArrowReference(); else void p.detect();
  };
  const status = p.loading ? '加载中' : p.capturing ? '正在截取' : p.saving ? '保存中' : !connected ? '设备未连接' : p.editingFrame ? '标记箭头方向' : p.dirty ? '未保存' : reference ? '方向已保存' : '未截取箭头';
  const primary = picking ? '取消框选' : reference ? p.observing && !p.live ? '识别中' : '识别一次' : p.profile?.roi ? '继续设置' : '设置角色箭头';
  return <div data-testid="perception-floating-body" className="flex h-96 min-h-0 max-h-full flex-col bg-canvas text-badge text-dim">
    {!p.editingFrame ? <><div className="flex h-6 shrink-0 items-center gap-1 border-b border-line bg-canvas px-2">
      <span className="mr-auto">角色箭头</span>
      {!p.editingFrame && reference ? <button type="button" className={`${FOLLOW_BUTTON} flex size-5 shrink-0 items-center justify-center p-0`} aria-label="重新设置箭头" title="重新设置箭头" disabled={busy || !connected} onClick={setup}><ScanLine aria-hidden="true" className="size-3" /></button> : null}
      {!p.editingFrame && !reference && p.profile?.roi ? <button type="button" className={`${FOLLOW_BUTTON} flex size-5 shrink-0 items-center justify-center p-0`} aria-label="重新框选" title="重新框选" disabled={busy || !connected} onClick={onPickRoi}><ScanLine aria-hidden="true" className="size-3" /></button> : null}
    </div>
    <div role="status" className="flex h-6 shrink-0 items-center gap-2 border-y border-line bg-raised px-2"><span aria-hidden="true" className="size-1.5 rounded-full bg-idle" />{status}</div></> : null}
    {p.error ? <div className="flex max-h-20 shrink-0 flex-wrap items-center gap-1 overflow-y-auto border-b border-line px-2 py-1"><span role="alert" className="min-w-0 break-words text-failed">{p.error}</span><button type="button" className={FOLLOW_BUTTON} disabled={busy} onClick={retry}>重试</button>{p.dirty ? <button type="button" className={FOLLOW_BUTTON} disabled={busy} onClick={() => { void (async () => { if (await confirmAction({ message: '放弃未保存的修改并重新加载？', confirmLabel: '放弃修改并重新加载' })) await p.reload(); })(); }}>放弃修改并重新加载</button> : null}</div> : null}
    <div data-testid="perception-floating-preview" className={`relative flex flex-1 overflow-hidden bg-canvas ${p.editingFrame ? 'min-h-0' : 'h-40 min-h-40'}`}>
      {p.editingFrame ? <div data-testid="perception-inline-reference" className="flex min-h-0 w-full flex-1 flex-col"><ArrowSetupEditor image={source(p.editingFrame.image)} width={p.editingFrame.width} height={p.editingFrame.height} onCancel={p.cancelAnnotation} onSave={draft => { const frozen = p.editingFrame; if (frozen) void p.completeAndTestArrowReference(frozen.targetId, { ...draft, image: frozen.image }); }} /></div> : frame ? <svg role="img" aria-label={p.observation ? '检测快照' : '参考箭头'} viewBox={`0 0 ${frame.width} ${frame.height}`} preserveAspectRatio="xMidYMid meet" className="h-full min-h-0 w-full"><image href={source(frame.image)} width={frame.width} height={frame.height} />{selected ? <g fill="none" stroke="currentColor" className="text-brand"><rect data-testid="perception-bbox" x={selected.bbox[0] * frame.width} y={selected.bbox[1] * frame.height} width={selected.bbox[2] * frame.width} height={selected.bbox[3] * frame.height} vectorEffect="non-scaling-stroke" /><line data-testid="perception-direction" x1={selected.center[0] * frame.width} y1={selected.center[1] * frame.height} x2={selected.tip[0] * frame.width} y2={selected.tip[1] * frame.height} strokeWidth={2} vectorEffect="non-scaling-stroke" /></g> : null}</svg> : null}
    </div>
    {!p.editingFrame ? <>
      <div className="flex h-6 shrink-0 items-center gap-2 border-t border-line px-2"><label className="flex items-center gap-1"><input type="checkbox" className={FOLLOW_CHECKBOX} checked={p.live} disabled={!p.live && (!reference || Boolean(reason) || picking)} onChange={() => { void p.prepareAndToggleLive(); }} />连续识别</label><span className="ml-auto truncate tabular-nums">{selected ? `已识别 · 画面朝向 ${selected.angle.toFixed(1)}°` : p.observation?.status === 'ambiguous' ? '方向不明确' : p.observation?.status === 'not_found' ? PERCEPTION_REASON[p.observation.reason ?? ''] ?? '未找到箭头' : ''}</span></div>
      <footer className="shrink-0 border-t border-line px-2 py-1"><button type="button" className={`${FOLLOW_BUTTON} w-full border-brand text-brand`} disabled={!picking && (busy || !connected || !p.profile || (Boolean(reference) && (Boolean(reason) || p.observing || p.live)))} onClick={() => { if (reference && !picking) void p.prepareAndDetect(); else setup(); }}>{primary}</button></footer>
    </> : null}
  </div>;
}
