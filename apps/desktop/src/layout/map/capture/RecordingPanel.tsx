/** 地图画布右上角的「录制地图」浮层：截图/导入与采集入口，采集中收起标题栏。 */
import { X } from 'lucide-react';
import { VIEWPORT_TOOL_BUTTON } from '@/layout/shell/viewport-tool-style';
import type { MapRailTool } from '../canvas/map-tool';
import { CapturePanel } from './CapturePanel';
import type { MinimapScanState } from './use-minimap-scan';

export function RecordingPanel({ hidden, scan, tool, deviceId, connected, expanded, imageBusy, disabledReason, onChooseTool, onToggleExpand, onClose, onContinue }: {
  readonly hidden: boolean;
  readonly scan: MinimapScanState;
  readonly tool: MapRailTool;
  readonly deviceId: string | null;
  readonly connected: boolean;
  /** The capture preview currently replaces the map canvas. */
  readonly expanded: boolean;
  readonly imageBusy: boolean;
  readonly disabledReason?: string;
  readonly onChooseTool: (tool: MapRailTool) => void;
  readonly onToggleExpand: () => void;
  readonly onClose: () => void;
  /** Continue scanning on top of the current map. */
  readonly onContinue?: () => void;
}) {
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
  return (
    <div role="region" aria-label="采集属性" hidden={hidden} className={`${hidden ? 'hidden' : 'flex'} group/recording absolute right-2 top-12 z-20 max-h-[calc(100%-64px)] ${scan.scanning ? 'w-64' : 'w-80'} max-w-[calc(100%-16px)] flex-col overflow-hidden rounded-sm border border-line bg-canvas`} onPointerDown={stop} onPointerUp={stop} onMouseDown={stop} onMouseUp={stop} onWheel={stop}>
      <div data-testid="recording-header" className={`flex h-6 shrink-0 items-center gap-2 border-b border-line bg-raised px-2 ${scan.scanning ? 'pointer-events-none absolute inset-x-0 top-0 z-30 bg-panel/95 opacity-0 group-hover/recording:pointer-events-auto group-hover/recording:opacity-100 group-focus-within/recording:pointer-events-auto group-focus-within/recording:opacity-100' : ''}`}>
        <h2 className="mr-auto text-badge font-medium text-fg">录制地图</h2>
        <button type="button" aria-label="关闭录制地图" title="关闭录制地图" className={VIEWPORT_TOOL_BUTTON} onClick={onClose}><X aria-hidden="true" /></button>
      </div>
      <section data-panel="采集" className="min-h-0 overflow-y-auto overscroll-contain">
        {!scan.scanning ? <div role="group" aria-label="地图来源" className="flex flex-wrap gap-1 border-b border-line bg-canvas px-2 py-1">
          <button type="button" className="h-6 rounded-sm px-1.5 text-badge text-dim hover:bg-raised disabled:opacity-40" disabled={scan.scanning || imageBusy} onClick={() => onChooseTool('screenshot')}>截图或导入</button>
          <button type="button" className="h-6 rounded-sm px-1.5 text-badge text-dim hover:bg-raised disabled:opacity-40" aria-pressed={tool === 'capture'} disabled={imageBusy} onClick={() => onChooseTool('capture')}>采集地图</button>
        </div> : null}
        <CapturePanel onDisplayed={scan.previewDisplayed}
          showCaptureFrame={scan.showCaptureFrame}
          onShowCaptureFrameChange={scan.setShowCaptureFrame}
          minOverlap={scan.minOverlap}
          onMinOverlapChange={scan.setMinOverlap}
          matchThreshold={scan.matchThreshold}
          onMatchThresholdChange={scan.setMatchThreshold}
          status={scan.status}
          error={scan.error}
          onDismissError={scan.dismissError}
          sourceChanged={scan.scanning && scan.sourceDeviceId !== deviceId}
          expanded={expanded}
          onExpand={onToggleExpand}
          onPause={() => void scan.togglePause()}
          onRefresh={() => void scan.refreshPreview()}
          profile={scan.profile}
          onProfileChange={scan.setProfile}
          onCapture={() => void scan.capture()}
          hasRoi={Boolean(scan.roi)}
          roiPreview={scan.roiPreview}
          liveDeviceId={scan.scanning ? scan.sourceDeviceId : connected ? deviceId : null}
          liveRoi={scan.scanning ? scan.sourceRoi : scan.roi}
          preview={scan.status?.preview ?? null}
          scanning={scan.scanning}
          busy={scan.busy}
          operation={scan.operation}
          connected={connected}
          disabledReason={disabledReason}
          name={scan.name}
          onNameChange={scan.setName}
          onPick={() => void scan.pickRoi()}
          onStart={() => void scan.start()}
          onContinue={onContinue}
          onStop={() => void scan.stop()}
          onCancel={() => void scan.cancel()}
        />
      </section>
    </div>
  );
}
