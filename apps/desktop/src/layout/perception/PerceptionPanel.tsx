import { PERCEPTION_REASON } from './perception-reason';
import type { ReactNode } from 'react';
import { confirmAction } from '@/components/ConfirmAction';

import { useNavigationStore } from '@/stores/navigation.store';
import { ArrowSetupEditor } from './ArrowSetupEditor';
import { PerceptionFloatingPanel } from './PerceptionFloatingPanel';
import { PerceptionCompass } from './PerceptionCompass';
import { perceptionDetectionReason, type PerceptionController } from './use-perception';

interface Props {
  readonly perception: PerceptionController;
  readonly connected: boolean;
  readonly onPickRoi: () => void;
  readonly showCompass?: boolean;
  readonly variant?: 'default' | 'floating';
}
const STATUS = { unconfigured: '未配置参考箭头', not_found: '未找到箭头', ambiguous: '方向不明确', matched: '已识别' };

const source = (image: string): string => image.startsWith('data:') ? image : `data:image/png;base64,${image}`;

const BUTTON = 'h-6 rounded-sm border border-line bg-raised px-1.5 text-badge text-dim hover:bg-active hover:text-fg focus-visible:outline-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-40';

/** One captured reference, edited in place beside its detection controls. */
export function PerceptionPanel(props: Props): ReactNode {
  return props.variant === 'floating' ? <PerceptionFloatingPanel {...props} /> : <DefaultPerceptionPanel {...props} />;
}
function DefaultPerceptionPanel({ perception: p, connected, onPickRoi, showCompass = true }: Props): ReactNode {
  const roiPickActive = useNavigationStore((state) => state.roiPickActive);
  const cancelRoiPick = useNavigationStore((state) => state.cancelRoiPick);
  const profile = p.profile;
  const busy = p.loading || p.saving || p.capturing;
  const active = profile?.targets.find((target) => target.id === profile.activeTargetId);
  const reference = active?.samples.at(-1);
  const observation = p.observation;
  const candidates = observation?.status === 'matched'
    ? observation.selected ? [observation.selected] : []
    : observation?.status === 'ambiguous' ? observation.candidates : [];
  const detectionReason = roiPickActive ? '请先完成区域框选' : perceptionDetectionReason(p, connected);
  const canDetect = !detectionReason;
  const frame = observation ?? reference;
  return <div className="flex min-w-0 flex-col bg-canvas text-badge">
    <div className="flex min-h-8 flex-wrap items-center gap-1 px-2 py-1">
      <span className="mr-auto leading-4 text-dim" role="status">{p.loading ? '加载中' : p.capturing ? '正在截取' : p.saving ? '保存中' : p.editingFrame ? '标注参考箭头' : p.dirty ? '未保存' : !profile ? '未加载' : reference ? '方向已保存' : '未截取箭头'}</span>
    </div>
    {p.error ? <div className="flex flex-wrap items-center gap-1 border-t border-line px-2 py-1">
      <span role="alert" className="break-words text-failed">{p.error}</span>
      <button type="button" className={BUTTON} disabled={busy} onClick={() => { if (!profile) void p.reload(); else if (profile.roi && !reference && !p.editingFrame) void p.beginArrowReference(); else if (p.dirty) void p.save(); else void p.detect(); }}>重试</button>
      {p.dirty ? <button type="button" className={BUTTON} disabled={busy} onClick={() => { void (async () => { if (await confirmAction({ message: '放弃未保存的修改并重新加载？', confirmLabel: '放弃修改并重新加载' })) await p.reload(); })(); }}>放弃修改并重新加载</button> : null}
    </div> : null}
    {!p.editingFrame && !p.capturing ? <div className="flex flex-wrap items-center gap-1 border-y border-line px-2 py-1">
      <button type="button" className={`${BUTTON} border-brand text-brand`} disabled={!profile || busy || !connected} onClick={() => {
        if (roiPickActive) { cancelRoiPick(); return; }
        p.cancelLive(); p.cancelAnnotation(); if (profile?.roi && !reference) void p.beginArrowReference(); else onPickRoi();
      }}>{roiPickActive ? '取消框选' : reference ? '重新设置箭头' : profile?.roi ? '继续设置' : '设置角色箭头'}</button>
      {profile?.roi && !reference ? <button type="button" className={BUTTON} disabled={busy || !connected || roiPickActive} onClick={() => { p.cancelLive(); p.cancelAnnotation(); onPickRoi(); }}>重新框选</button> : null}
      {reference ? <button type="button" className={BUTTON} disabled={!canDetect || p.observing || p.live} onClick={() => void p.prepareAndDetect()}>{p.observing && !p.live ? '识别中' : '重新测试'}</button> : null}
      {reference && showCompass ? <label className="ml-auto flex min-h-6 items-center gap-1 text-dim"><input type="checkbox" checked={p.live} disabled={!p.live && !canDetect} onChange={() => void p.prepareAndToggleLive()} />连续识别</label> : null}
    </div> : null}
    {p.capturing ? <div role="status" className="flex h-24 items-center justify-center text-dim">正在截取箭头画面…</div> : null}
    {roiPickActive ? <span role="status" className="px-2 py-1 text-dim">框住角色箭头，尽量贴近边缘</span> : null}
    {p.editingFrame ? <div className="h-[320px] min-h-0 max-w-full border-y border-line" data-testid="perception-inline-reference">
      <ArrowSetupEditor image={source(p.editingFrame.image)} width={p.editingFrame.width} height={p.editingFrame.height}
        onCancel={p.cancelAnnotation} onSave={(draft) => { if (p.editingFrame) void p.completeAndTestArrowReference(p.editingFrame.targetId, { ...draft, image: p.editingFrame.image }); }} />
    </div> : null}
    {!connected && !p.editingFrame ? <span role="status" className="px-2 py-1 text-dim">设备未连接</span> : null}
    {frame && !p.editingFrame ? <div className="flex min-w-0 flex-col">
      <span className="flex min-h-5 shrink-0 items-center border-y border-line bg-raised px-2 text-dim leading-4">{observation
        ? p.error ? '检测失败 · 保留快照' : p.observing && !p.live ? '检测中 · 上次快照' : (observation.reason && PERCEPTION_REASON[observation.reason]) || STATUS[observation.status]
        : '已设置的箭头'}{!p.error && observation?.status === 'matched' && observation.selected ? ` · 画面朝向 ${observation.selected.angle.toFixed(1)}°` : ''}</span>
      
      
      
      <svg role="img" aria-label={observation ? '检测快照' : '已设置的箭头'} viewBox={`0 0 ${frame.width} ${frame.height}`} className="block h-auto w-full bg-canvas">
        <image href={source(frame.image)} width={frame.width} height={frame.height} />
        {!observation && reference ? <g stroke="currentColor" className="text-brand" fill="none" strokeWidth={2}>
          <polygon points={reference.polygon.map(([x, y]) => `${x * (frame.width - 1)},${y * (frame.height - 1)}`).join(' ')} />
          <line data-testid="reference-direction" x1={reference.center[0] * (frame.width - 1)} y1={reference.center[1] * (frame.height - 1)} x2={reference.tip[0] * (frame.width - 1)} y2={reference.tip[1] * (frame.height - 1)} />
          <circle cx={reference.center[0] * (frame.width - 1)} cy={reference.center[1] * (frame.height - 1)} r={3} />
          <circle cx={reference.tip[0] * (frame.width - 1)} cy={reference.tip[1] * (frame.height - 1)} r={2} fill="currentColor" />
        </g> : null}
        {!p.error && observation && candidates.map((candidate, index) => <g key={`${candidate.sampleId}:${index}`} className="text-brand" stroke="currentColor" fill="none" strokeWidth={2} strokeDasharray={observation.status === 'ambiguous' ? '4 3' : undefined}>
          <rect data-testid="perception-bbox" x={candidate.bbox[0] * frame.width} y={candidate.bbox[1] * frame.height} width={candidate.bbox[2] * frame.width} height={candidate.bbox[3] * frame.height} />
          <line data-testid="perception-direction" x1={candidate.center[0] * frame.width} y1={candidate.center[1] * frame.height} x2={candidate.tip[0] * frame.width} y2={candidate.tip[1] * frame.height} />
          <circle cx={candidate.center[0] * frame.width} cy={candidate.center[1] * frame.height} r={3} />
          <circle cx={candidate.tip[0] * frame.width} cy={candidate.tip[1] * frame.height} r={2} fill="currentColor" />
        </g>)}
      </svg>
      {showCompass && observation ? <PerceptionCompass angle={connected && !p.dirty && !p.editingFrame && !p.error && observation.status === 'matched' && observation.selected ? observation.selected.angle : null} /> : null}
      {observation?.diagnostics ? <details className="text-dim"><summary className="min-h-5 cursor-pointer border-y border-line bg-raised px-2 focus-visible:outline-2 focus-visible:outline-brand">检测详情</summary><div className="flex flex-col gap-1 px-2 py-1 tabular-nums"><span>图像 {observation.width} × {observation.height} px</span>{observation.diagnostics.referenceArea!==undefined ? <span>参考像素 {observation.diagnostics.referenceArea}</span>:null}{observation.diagnostics.foregroundPixels!==undefined ? <span>提取像素 {observation.diagnostics.foregroundPixels}</span>:null}{observation.diagnostics.componentAreas ? <span>连通块 {observation.diagnostics.componentAreas.slice(0,16).join(' / ')||'无'}</span>:null}{observation.diagnostics.bestScore!==undefined ? <span>形状匹配 {observation.diagnostics.bestScore.toFixed(3)}</span>:null}</div></details>:null}
    </div> : null}
  </div>;
}
