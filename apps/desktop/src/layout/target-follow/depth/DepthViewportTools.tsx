import { useId, useState } from 'react';
import { FolderPlus, Grid2X2, Cpu, Play, Route, ScanLine, Settings2, Shield, Square, X } from 'lucide-react';
import type { DepthBackend } from '@/lib/rpc/depth';
import { VIEWPORT_TOOL_BUTTON, VIEWPORT_TOOL_BUTTON_ON, VIEWPORT_TOOL_GROUP } from '@/layout/shell/viewport-tool-style';
import type { AvoidanceConfig } from '@/lib/rpc/avoidance-types';
import { AvoidancePanel, type DepthConfigSection } from './AvoidancePanel';

interface Props {
  active: boolean; ready: boolean; running: boolean; backend: DepthBackend;
  gridVisible: boolean; onToggleGrid: () => void;
  showRoi?: boolean; showMask?: boolean; onToggleRoi?: () => void; onToggleMask?: () => void;
  routeEnabled: boolean; onToggleRoute: () => void;
  config: AvoidanceConfig; onConfig: (config: AvoidanceConfig) => void;
  editing: 'roi' | 'mask' | null; onEditing: (mode: 'roi' | 'mask' | null) => void;
  onToggle: () => void; onBackend: (backend: DepthBackend) => void;
  /** 引擎能跑深度但还没有模型：开始键换成导入 `.onnx`。 */
  missingModel: boolean;
  /** 引擎里没有 onnxruntime：导入模型也跑不了。 */
  runtimeMissing: boolean;
  importingModel: boolean;
  onImportModel: () => void;
}

/** Right-edge canvas tools; configuration never starts inference or device motion. */
export function DepthViewportTools(p: Props) {
  const [open, setOpen] = useState<'backend' | DepthConfigSection | null>(null);
  const id = useId();
  const running = p.active && p.running && p.ready;
  const action = running ? '停止深度预览' : '开始深度预览';
  const toggle = (section: NonNullable<typeof open>) => {
    const next = open === section ? null : section;
    setOpen(next); p.onEditing(next === 'roi' || next === 'mask' ? next : null);
  };
  const tool = (label: string, section: NonNullable<typeof open>, icon: React.ReactNode) => <button type="button" aria-label={label} title={label} aria-expanded={open === section} aria-controls={`${id}-menu`} disabled={!p.active} onClick={() => toggle(section)} className={`${VIEWPORT_TOOL_BUTTON} ${open === section ? VIEWPORT_TOOL_BUTTON_ON : ''}`}>{icon}</button>;
  return <div className="pointer-events-none absolute inset-0 z-20">
    <div role="toolbar" aria-label="深度预览工具" className="pointer-events-auto absolute right-2 top-2 flex flex-col gap-2" onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
      <div role="group" aria-label="深度运行" className={VIEWPORT_TOOL_GROUP}>
        {p.missingModel ? (
          <button type="button" aria-label="导入深度模型" title={p.importingModel ? '正在导入深度模型' : '导入 .onnx 深度模型（如 Depth Anything V2 Small）'} disabled={!p.active || p.importingModel} onClick={p.onImportModel} className={VIEWPORT_TOOL_BUTTON}><FolderPlus aria-hidden="true" /></button>
        ) : (
          <button type="button" aria-label={action} title={p.runtimeMissing ? '深度估计需要 onnxruntime，请更新引擎组件' : action} aria-pressed={running} disabled={!p.active || !p.ready || p.runtimeMissing} onClick={p.onToggle} className={`${VIEWPORT_TOOL_BUTTON} ${running ? VIEWPORT_TOOL_BUTTON_ON : ''}`}>{running ? <Square aria-hidden="true" /> : <Play aria-hidden="true" />}</button>
        )}
      </div>
      <div role="group" aria-label="推理设备" className={VIEWPORT_TOOL_GROUP}>{tool(`深度推理设备：${p.backend === 'auto' ? '自动' : p.backend.toUpperCase()}`, 'backend', <Cpu aria-hidden="true" />)}</div>
      <div role="group" aria-label="路线" className={VIEWPORT_TOOL_GROUP}>
        <button type="button" aria-label="规划路线" title="规划路线" aria-pressed={p.routeEnabled} disabled={!p.active || !p.ready} onClick={p.onToggleRoute} className={`${VIEWPORT_TOOL_BUTTON} ${p.routeEnabled ? VIEWPORT_TOOL_BUTTON_ON : ''}`}><Route aria-hidden="true" /></button>
      </div>
      <div role="group" aria-label="深度显示" className={`${VIEWPORT_TOOL_GROUP} flex-col`}><button type="button" aria-label="距离网格" title="距离网格" aria-pressed={p.gridVisible} disabled={!p.active} onClick={p.onToggleGrid} className={`${VIEWPORT_TOOL_BUTTON} ${p.gridVisible ? VIEWPORT_TOOL_BUTTON_ON : ''}`}><Grid2X2 aria-hidden="true" /></button>
        <button type="button" aria-label="显示前方检测区" title="显示前方检测区" aria-pressed={p.showRoi ?? true} disabled={!p.active} onClick={p.onToggleRoi} className={`${VIEWPORT_TOOL_BUTTON} ${p.showRoi !== false ? VIEWPORT_TOOL_BUTTON_ON : ''}`}><ScanLine aria-hidden="true" /></button>
        <button type="button" aria-label="显示角色屏蔽区" title="显示角色屏蔽区" aria-pressed={p.showMask ?? true} disabled={!p.active} onClick={p.onToggleMask} className={`${VIEWPORT_TOOL_BUTTON} ${p.showMask !== false ? VIEWPORT_TOOL_BUTTON_ON : ''}`}><Shield aria-hidden="true" /></button>
      </div>
      <div role="group" aria-label="深度配置" className={`${VIEWPORT_TOOL_GROUP} flex-col`}>
        {tool('障碍阈值', 'threshold', <Settings2 aria-hidden="true" />)}
        {tool('前方检测区', 'roi', <ScanLine aria-hidden="true" />)}
        {tool('角色屏蔽区', 'mask', <Shield aria-hidden="true" />)}
      </div>
    </div>
    {open ? <div id={`${id}-menu`} role="region" aria-label={open === 'backend' ? '推理设备菜单' : open === 'threshold' ? '障碍阈值菜单' : open === 'roi' ? '前方检测区菜单' : '角色屏蔽区菜单'} className="pointer-events-auto absolute right-11 top-2 max-h-[calc(100%-3rem)] max-w-[calc(100%-3.25rem)] overflow-auto rounded-sm border border-line bg-panel" onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') { setOpen(null); p.onEditing(null); } }}>
      <div className="flex items-center justify-between border-b border-line px-2 py-1 text-badge text-dim"><span>{open === 'backend' ? '推理设备' : open === 'threshold' ? '障碍阈值' : open === 'roi' ? '前方检测区' : '角色屏蔽区'}</span><button type="button" aria-label="关闭配置菜单" className={VIEWPORT_TOOL_BUTTON} onClick={() => { setOpen(null); p.onEditing(null); }}><X aria-hidden="true" /></button></div>
      <fieldset disabled={!p.active} className="min-w-0">
        {open === 'backend' ? <label className="flex items-center gap-3 p-2 text-badge text-fg">推理设备<select aria-label="深度推理设备" value={p.backend} onChange={event => p.onBackend(event.target.value as DepthBackend)} className="h-6 border border-line bg-canvas px-1"><option value="auto">自动</option><option value="cpu">CPU</option><option value="gpu">GPU</option></select></label> : <>
          <AvoidancePanel section={open} config={p.config} onConfig={p.onConfig} />
        </>}
      </fieldset>
    </div> : null}
  </div>;
}
