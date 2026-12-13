import { Plus, ScanLine, Upload, Trash2 } from 'lucide-react';
import type { SegmentationStatus } from '@/lib/rpc/segmentation';
import type { SegmentationConfig as Config } from './use-segmentation-preview';
import { VIEWPORT_TOOL_BUTTON } from '@/layout/shell/viewport-tool-style';

import { SegmentationCategoryRows } from './SegmentationCategoryRows';
import { getNavigationCategories } from './segmentation-categories';

const field = 'h-6 min-w-0 border border-line bg-canvas px-1 text-badge text-fg outline-none focus:border-brand';
export function SegmentationConfig({ config, onChange, status, onCapture, onUpload, busy, sampleLabel, onSampleLabel }: { config: Config; onChange: (config: Config) => void; status: SegmentationStatus | null; onCapture: () => void; onUpload: () => void; busy: boolean; sampleLabel: string; onSampleLabel: (label: string) => void }) {
  const models = status?.models.filter(model => model.mode === config.mode) ?? [];
  return <div className="space-y-2 border-b border-line p-2 text-badge text-dim">
    <div className="flex gap-1"><select aria-label="分割模式" className={`${field} flex-1`} value={config.mode} onChange={event => onChange({ ...config, mode: event.target.value as Config['mode'], model: undefined })}><option value="yoloe">YOLOE</option><option value="semantic">固定类别语义</option></select><label className="flex items-center gap-1">置信度<input aria-label="分割置信度" className={`${field} w-14 tabular-nums`} type="number" min="0.01" max="1" step="0.05" value={config.conf} onChange={event => { const conf = Number(event.target.value); if (conf >= .01 && conf <= 1) onChange({ ...config, conf }); }} /></label></div>
    <select aria-label="分割模型" className={`${field} w-full`} value={config.model ?? ''} onChange={event => onChange({ ...config, model: event.target.value || undefined })}><option value="">默认模型</option>{models.map(model => <option key={model.id} value={model.id} disabled={!model.present}>{model.label}{!model.present ? ' · 未安装' : ''}</option>)}</select>
    {status && !status.available && status.runtime.reason ? <p role="alert" className="text-err">{status.runtime.reason}</p> : null}
    {config.mode === 'yoloe' && <>
      <SegmentationCategoryRows config={config} onChange={onChange} />
      <select aria-label="样本所属目标" className={`${field} w-full`} value={sampleLabel} onChange={event => onSampleLabel(event.target.value)}>{getNavigationCategories(config).filter(category => config.textPrompts.some(prompt => prompt.label === category.id)).map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</select>
      <div className="flex items-center gap-1"><button type="button" aria-label="添加文字目标" className={VIEWPORT_TOOL_BUTTON} onClick={() => onChange({ ...config, textPrompts: [...config.textPrompts, { label: '', text: '' }] })}><Plus aria-hidden="true" /></button><button type="button" disabled={busy || !sampleLabel.trim()} className={`${VIEWPORT_TOOL_BUTTON} !w-auto gap-1 px-1`} onClick={onCapture}><ScanLine aria-hidden="true" />框选样本</button><button type="button" disabled={busy || !sampleLabel.trim()} className={`${VIEWPORT_TOOL_BUTTON} !w-auto gap-1 px-1`} onClick={onUpload}><Upload aria-hidden="true" />参考图</button></div>
      {config.examples.map((example, index) => <div key={index} className="flex items-center justify-between"><span>{getNavigationCategories(config).find(category => category.id === example.label)?.name ?? example.label} · 样本 {index + 1}</span><button type="button" aria-label={`删除样本 ${index + 1}`} className={VIEWPORT_TOOL_BUTTON} onClick={() => onChange({ ...config, examples: config.examples.filter((_, i) => i !== index) })}><Trash2 aria-hidden="true" /></button></div>)}
    </>}
  </div>;
}
