/** 采集停靠区：配置、单一预览、生命周期操作与就地错误。 */
import { Camera, Maximize2, Pause, Play, RefreshCw, RotateCw, Scan, Settings2, Square, X } from 'lucide-react';
import type { NormRect } from '@/types';
import { LiveCaptureRoi } from './LiveCaptureRoi';
import { CompactScanImage } from './CompactScanImage';
import { type ReactNode, useState } from 'react';

import type { NavCaptureProfile, NavScanStatus } from '@/lib/rpc/nav';
import { cn } from '@/lib/utils';

import { FOLLOW_BUTTON as NAV_BUTTON, FOLLOW_FIELD as NAV_FIELD } from '../../nav-common/follow-panel-style';
import { scanStatusLabel } from './scan-status';
import type { MinimapScanOperation } from './use-minimap-scan';

interface CapturePanelProps {
  readonly showCaptureFrame?: boolean;
  readonly onShowCaptureFrameChange?: (show: boolean) => void;
  readonly minOverlap?: number;
  readonly onMinOverlapChange?: (value: number) => void;
  readonly matchThreshold?: number;
  readonly onMatchThresholdChange?: (value: number) => void;
  readonly profile: NavCaptureProfile;
  readonly onProfileChange: (profile: NavCaptureProfile) => void;
  readonly onCapture: () => void;
  readonly hasRoi: boolean;
  readonly roiPreview: string | null;
  readonly liveDeviceId?: string | null;
  readonly liveRoi?: NormRect | null;
  readonly preview: string | null;
  readonly scanning: boolean;
  readonly busy: boolean;
  readonly operation?: MinimapScanOperation | null;
  readonly connected: boolean;
  readonly disabledReason?: string;
  readonly name: string;
  readonly status?: NavScanStatus | null;
  readonly error?: string;
  readonly sourceChanged?: boolean;
  readonly expanded?: boolean;
  readonly onExpand?: () => void;
  readonly onDisplayed?: (scanId: string, placed: number) => void;
  readonly onPause?: () => void;
  readonly onRefresh?: () => void;
  readonly onDismissError?: () => void;
  readonly onNameChange: (name: string) => void;
  readonly onPick: () => void;
  readonly onContinue?: () => void;
  readonly onStart: () => void;
  readonly onStop: () => void;
  readonly onCancel: () => void;
}

const ICON_BUTTON = cn(NAV_BUTTON, 'flex size-6 shrink-0 items-center justify-center p-0');
// Opacity (not visibility) keeps the buttons in keyboard order; hidden controls cannot intercept the preview.
const REVEAL = 'group-hover/recording:opacity-100 group-hover/recording:pointer-events-auto group-focus-within/recording:opacity-100 group-focus-within/recording:pointer-events-auto opacity-0 pointer-events-none group-hover/capture:opacity-100 group-hover/capture:pointer-events-auto group-focus-within/capture:opacity-100 group-focus-within/capture:pointer-events-auto';

export function CapturePanel({
  showCaptureFrame = true, onShowCaptureFrameChange, minOverlap = .25, onMinOverlapChange, matchThreshold = .5, onMatchThresholdChange, profile, onProfileChange, onCapture, hasRoi, roiPreview, liveDeviceId, liveRoi, preview, scanning, busy, operation,
  connected, disabledReason, name, status, error, sourceChanged, expanded, onExpand, onPause,
  onRefresh, onDismissError, onNameChange, onPick, onStart, onContinue, onStop, onCancel, onDisplayed,
}: CapturePanelProps): ReactNode {
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const paused = Boolean(status?.paused);
  const stopped = status?.active === false;
  const image = scanning ? preview ?? roiPreview : roiPreview;
  const unavailable = !connected || Boolean(disabledReason);
  const stateLabel = !scanning ? disabledReason || (connected ? '待采集' : '设备未连接') : scanStatusLabel(status);
  const pauseLabel = operation === 'pause' ? '正在暂停…' : operation === 'resume' ? '正在继续…' : paused ? '继续' : '暂停';
  const saveLabel = operation === 'save' ? '正在保存…' : '结束并保存';
  const cancelLabel = operation === 'cancel' ? '正在取消…' : '取消';
  const captureLabel = operation === 'capture' ? '正在截图…' : '截取并保存';
  const pickLabel = operation === 'pick-roi' ? '框选中…' : hasRoi ? '重新框选' : '框选区域';
  const busyLabel = operation === 'pause' || operation === 'resume' ? pauseLabel : operation === 'save' ? saveLabel : operation === 'cancel' ? cancelLabel : stateLabel;
  const config = <div className="flex flex-col gap-1 bg-canvas px-2 py-1">
    <label className="flex min-h-6 items-center gap-2 text-badge text-dim">
      <input type="checkbox" className="size-3 accent-brand" checked={showCaptureFrame} onChange={(event) => onShowCaptureFrameChange?.(event.target.checked)} />显示采集框
    </label>
    <label className="flex min-h-6 items-center gap-2 text-badge text-dim">
      <span className="shrink-0">匹配阈值</span>
      <input type="range" aria-label="匹配阈值" min={0.3} max={0.9} step={0.01} value={matchThreshold}
        disabled={busy || !onMatchThresholdChange} onChange={(event) => onMatchThresholdChange?.(Number(event.target.value))} className="min-w-0 flex-1 accent-brand" />
      <output className="w-8 text-right tabular-nums">{matchThreshold.toFixed(2)}</output>
    </label>
    <label className="flex min-h-6 items-center gap-2 text-badge text-dim">
      <span className="shrink-0">最小重叠</span>
      <input type="range" aria-label="最小重叠" min={0.1} max={0.9} step={0.01} value={minOverlap}
        disabled={busy || !onMinOverlapChange} onChange={(event) => onMinOverlapChange?.(Number(event.target.value))} className="min-w-0 flex-1 accent-brand" />
      <output className="w-8 text-right tabular-nums">{Math.round(minOverlap * 100)}%</output>
    </label>
    <label className="flex min-h-6 items-center gap-2 text-badge text-dim">
      <span className="shrink-0">名称</span>
      <input value={name} aria-label="地图名称" maxLength={100} disabled={busy} onChange={(event) => onNameChange(event.target.value)} className={cn(NAV_FIELD, 'min-w-0 flex-1')} />
    </label>
  </div>;

  return (
    <section aria-label="采集" data-testid="capture-panel" aria-busy={busy} className="group/capture relative flex min-w-0 shrink-0 flex-col bg-canvas">
      {!scanning ? <div className="flex items-center gap-1.5 border-b border-line bg-canvas px-2 py-1">
        <label htmlFor="nav-capture-profile" className="shrink-0 text-badge text-dim">模式</label>
        <select id="nav-capture-profile" aria-label="采集模式" value={profile} disabled={busy}
          onChange={(event) => onProfileChange(event.target.value as NavCaptureProfile)} className={cn(NAV_FIELD, 'min-w-0 flex-1')}>
          <option value="manual">手动选区</option><option value="world-map">大地图</option>
        </select>
        <button type="button" data-testid={hasRoi ? 'minimap-roi-repick' : 'minimap-roi-pick'} aria-label={pickLabel} title={pickLabel} onClick={onPick} disabled={unavailable || busy} className={ICON_BUTTON}><Scan aria-hidden="true" className="size-3.5" /></button>
      </div> : null}

      <div className="relative">
      <div className={cn('flex items-center gap-1 px-2', scanning ? 'absolute inset-x-0 bottom-10 z-10 bg-panel/95 py-1 text-badge' : 'h-6 border-y border-line bg-raised', scanning && !settingsOpen && !confirmDiscard && REVEAL)}>
        <span role="status" aria-live="polite" className="flex min-w-0 flex-1 items-center gap-1.5 text-badge text-dim">
          <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', scanning && !paused && !stopped ? 'bg-confirmed' : 'bg-idle')} />
          {busy ? busyLabel : stateLabel}
        </span>
        {scanning && status && status.placed > 0 ? <span className="text-badge tabular-nums text-dim" title={`${status.width} × ${status.height}`}>{status.placed} 帧 · {Math.floor(status.elapsedMs / 1000)}s</span> : null}
        {onRefresh && !scanning ? <button type="button" aria-label={operation === 'preview' ? '正在刷新预览…' : '刷新选区预览'} title="刷新选区预览" onClick={onRefresh} disabled={unavailable || !hasRoi || busy} className={ICON_BUTTON}><RefreshCw aria-hidden="true" className="size-3.5" /></button> : null}
        {onExpand && (image || expanded) ? <button type="button" aria-label={expanded ? '返回地图' : '放大采集预览'} title={expanded ? '返回地图' : '放大采集预览'} aria-pressed={expanded} onClick={onExpand} className={ICON_BUTTON}><Maximize2 aria-hidden="true" className="size-3.5" /></button> : null}
      </div>
      <div data-testid="navigation-capture" className="flex h-40 min-h-40 items-center justify-center overflow-hidden bg-canvas">
        {scanning && preview ? <CompactScanImage image={preview} scanId={status?.scanId} placed={status?.placed} onDisplayed={onDisplayed} /> : liveDeviceId !== undefined ? <LiveCaptureRoi deviceId={liveDeviceId} roi={liveRoi ?? null} /> : roiPreview ? <img data-testid="minimap-roi-preview" src={roiPreview} alt="选区" className="max-h-full max-w-full object-contain" /> : null}
      </div>
      {scanning && settingsOpen ? <div role="group" aria-label="采集设置" className="absolute inset-x-0 bottom-10 top-9 z-20 overflow-y-auto overscroll-contain border-b border-line bg-canvas">{config}</div> : null}
      {scanning ? <div data-testid="capture-controls" className={cn('absolute inset-x-0 bottom-0 z-20 flex items-center gap-1 bg-panel/95 p-1', !confirmDiscard && !settingsOpen && REVEAL)}>
        {confirmDiscard ? <div className="flex min-h-8 flex-1 flex-wrap items-center gap-1" role="group" aria-label="确认丢弃采集">
          <span className="mr-auto text-badge text-dim">丢弃当前采集？</span>
          <button type="button" autoFocus onClick={() => setConfirmDiscard(false)} disabled={busy} className={NAV_BUTTON}>保留</button>
          <button type="button" onClick={() => { setConfirmDiscard(false); onCancel(); }} disabled={busy} className={cn(NAV_BUTTON, 'text-failed')}>确认丢弃</button>
        </div> : <>
          <button type="button" aria-label="采集设置" title="采集设置" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(value => !value)} className={ICON_BUTTON}><Settings2 aria-hidden="true" className="size-3.5" /></button>
          <span className="flex-1" />
          {onPause && !stopped ? <button type="button" aria-label={pauseLabel} title={pauseLabel} onClick={onPause} disabled={busy} className={ICON_BUTTON}>{paused ? <Play aria-hidden="true" className="size-3.5" /> : <Pause aria-hidden="true" className="size-3.5" />}</button> : null}
          <button type="button" data-testid="minimap-stop" aria-label={saveLabel} title={saveLabel} onClick={() => { setConfirmDiscard(false); onStop(); }} disabled={busy || !status?.placed} className={cn(ICON_BUTTON, 'border-brand text-brand')}><Square aria-hidden="true" className="size-3.5" /></button>
          <button type="button" aria-label={cancelLabel} title={cancelLabel} onClick={() => { setSettingsOpen(false); setConfirmDiscard(true); }} disabled={busy} className={ICON_BUTTON}><X aria-hidden="true" className="size-3.5" /></button>
        </>}
      </div> : <>
        {config}
        <div className="flex items-center gap-1 border-t border-line bg-canvas px-2 py-1">
          <button type="button" aria-label={captureLabel} title={captureLabel} onClick={onCapture} disabled={unavailable || !hasRoi || busy} className={ICON_BUTTON}><Camera aria-hidden="true" className="size-3.5" /></button>
          <button type="button" data-testid="minimap-start" onClick={() => { setSettingsOpen(false); onStart(); }} disabled={unavailable || !hasRoi || busy} className={cn(NAV_BUTTON, 'flex min-w-0 flex-1 items-center justify-center gap-1 border-brand text-brand')}><Play aria-hidden="true" className="size-3.5" />{operation === 'start' ? '正在启动…' : '开始采集'}</button>
          {onContinue ? <button type="button" aria-label="基于当前地图继续采集" title="基于当前地图继续采集" onClick={onContinue} disabled={unavailable || !hasRoi || busy} className={cn(ICON_BUTTON, 'text-brand')}><RotateCw aria-hidden="true" className="size-3.5" /></button> : null}
        </div>
      </>}
      </div>
      {sourceChanged && scanning ? <p role="status" className="border-t border-line px-2 py-1 text-badge text-pending">采集仍绑定原设备</p> : null}
      {error ? <div role="alert" className="flex items-start gap-1 border-t border-line p-2 text-badge text-failed">
        <span className="min-w-0 flex-1 break-words">{error}</span>
        {onDismissError ? <button type="button" aria-label="关闭采集错误" title="关闭采集错误" onClick={onDismissError} className={ICON_BUTTON}><X aria-hidden="true" className="size-3.5" /></button> : null}
      </div> : null}
    </section>
  );
}
