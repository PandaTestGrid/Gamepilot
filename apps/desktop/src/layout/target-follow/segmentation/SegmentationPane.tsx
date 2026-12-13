import './segmentation-workspace.css';
import { useEffect, useRef, useState } from 'react';
import { Play, Square, ShieldOff, Trash2 } from 'lucide-react';
import { segmentationStatus, type SegmentationStatus } from '@/lib/rpc/segmentation';
import { messageOf } from '@/lib/errors';
import { loadSegmentationConfig, saveSegmentationConfig } from './segmentation-config-storage';
import { useSegmentationWindowClose } from './use-segmentation-window-close';
import { depthPreviewFrame } from '../depth/depth-preview-frame';
import { useSegmentationPreview } from './use-segmentation-preview';
import { SegmentationConfig as ConfigPanel } from './SegmentationConfig';
import { SegmentationSampleEditor, type SegmentationSampleImage } from './SegmentationSampleEditor';
import { VIEWPORT_TOOL_BUTTON, VIEWPORT_TOOL_BUTTON_ON } from '@/layout/shell/viewport-tool-style';

function loadImage(image: string): Promise<SegmentationSampleImage> {
  return new Promise((resolve, reject) => {
    const element = new Image();
    element.onload = () => element.naturalWidth > 0 && element.naturalHeight > 0 ? resolve({ image, width: element.naturalWidth, height: element.naturalHeight }) : reject(new Error('参考图尺寸无效'));
    element.onerror = () => reject(new Error('参考图读取失败'));
    element.src = image;
  });
}

/** Standalone workspace; opening never starts inference. */
export function SegmentationPane({ deviceId, active }: { deviceId: string; active: boolean }) {
  const open = true;
  const [loaded] = useState(() => loadSegmentationConfig(deviceId));
  const [config, setConfig] = useState(loaded.config);
  const [storageError, setStorageError] = useState(loaded.error);
  const lastConfig = useRef(config);
  useEffect(() => {
    if (lastConfig.current === config) return;
    lastConfig.current = config;
    setStorageError(saveSegmentationConfig(deviceId, config));
  }, [deviceId, config]);
  const [status, setStatus] = useState<SegmentationStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sample, setSample] = useState<SegmentationSampleImage | null>(null);
  const [busy, setBusy] = useState(false);
  const [editingExclusion, setEditingExclusion] = useState(false);
  const [selectedSampleLabel, setSelectedSampleLabel] = useState('');
  const sampleLabel = config.textPrompts.some(prompt => prompt.label === selectedSampleLabel) ? selectedSampleLabel : config.textPrompts.find(prompt => prompt.label.trim())?.label ?? '';
  const [views, setViews] = useState(['原图', '分割', '叠加']);
  const upload = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const preview = useSegmentationPreview(deviceId, active && open && !sample, config);
  useSegmentationWindowClose(preview.stop);
  useEffect(() => {
    const current = ++generation.current;
    if (!open || !active) return;
    void segmentationStatus(config.mode, config.model).then(value => { if (current === generation.current) { setStatus(value); setStatusError(null); } }).catch(reason => { if (current === generation.current) setStatusError(messageOf(reason)); });
    return () => { generation.current += 1; };
  }, [open, active, deviceId, config.mode, config.model]);
  const availability = `${deviceId}:${active}:${open}:${config.mode}:${config.model ?? ''}`;
  const [context, setContext] = useState(availability);
  if (context !== availability) { setContext(availability); setSample(null); setBusy(false); setError(null); setStatus(null); setStatusError(null); }
  async function capture(exclusion = false) {
    setEditingExclusion(exclusion);
    const token = generation.current;
    setBusy(true); setError(null);
    try {
      const image = await depthPreviewFrame(deviceId);
      if (!image) throw new Error('当前设备没有可用画面');
      const source = await loadImage(image);
      if (token === generation.current) setSample(source);
    } catch (reason) { if (token === generation.current) setError(messageOf(reason)); }
    finally { if (token === generation.current) setBusy(false); }
  }
  const model = status?.models.find(item => item.mode === config.mode && (!config.model || item.id === config.model));
  const validPrompts = config.mode === 'semantic' || (config.textPrompts.length > 0 && config.textPrompts.every(prompt => prompt.label.trim() && (prompt.text.trim() || config.examples.some(example => example.label === prompt.label))));
  const snapshot = preview.snapshot;
  return <div className="relative flex h-full min-w-0 flex-col bg-panel text-fg">
    {open && active && <section aria-label="分割预览面板" className="flex h-full min-w-0 flex-col overflow-hidden bg-panel text-badge text-fg" onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <header className="flex h-8 shrink-0 items-center gap-1 border-b border-line px-2"><span className="flex-1">分割预览</span><button type="button" aria-label={preview.running ? '停止分割预览' : '开始分割预览'} disabled={!preview.ready || !model?.present || !status?.available || !validPrompts || Boolean(sample)} aria-pressed={preview.running} className={`${VIEWPORT_TOOL_BUTTON} ${preview.running ? VIEWPORT_TOOL_BUTTON_ON : ''}`} onClick={preview.toggle}>{preview.running ? <Square aria-hidden="true" /> : <Play aria-hidden="true" />}</button></header>
      <div className="segmentation-workspace min-h-0 flex-1"><aside className="min-h-0"><ConfigPanel config={config} onChange={value => { setConfig(value); setSample(null); }} sampleLabel={sampleLabel} onSampleLabel={setSelectedSampleLabel} status={status} onCapture={() => void capture()} onUpload={() => upload.current?.click()} busy={busy || !preview.ready} />
        <div className="border-b border-line p-2">
          <button type="button" disabled={busy || !preview.ready || (config.exclusions?.length ?? 0) >= 32} className={`${VIEWPORT_TOOL_BUTTON} !w-auto gap-1 px-1`} onClick={() => void capture(true)}><ShieldOff aria-hidden="true" />屏蔽区域</button>
          {config.exclusions?.map((_, index) => <div key={index} className="flex items-center justify-between py-1"><span>区域 {index + 1}</span><button type="button" aria-label={`删除屏蔽区域 ${index + 1}`} className={VIEWPORT_TOOL_BUTTON} onClick={() => setConfig(value => ({ ...value, exclusions: value.exclusions?.filter((__, i) => i !== index) }))}><Trash2 aria-hidden="true" /></button></div>)}
        </div>
        </aside><div className="segmentation-results flex min-w-0 flex-col"><div className="flex gap-1 border-b border-line p-1">{['原图', '分割', '叠加'].map(name => <button type="button" key={name} aria-pressed={views.includes(name)} className={`h-6 flex-1 hover:bg-raised focus-visible:outline-brand ${views.includes(name) ? 'text-brand' : 'text-dim'}`} onClick={() => setViews(value => value.includes(name) ? value.filter(item => item !== name) : [...value, name])}>{name}</button>)}</div>
        <div className="segmentation-comparisons min-h-0 flex-1">{views.map(name => <figure key={name} className="flex min-w-0 flex-col border-b border-line"><figcaption className="px-2 py-1 text-dim">{name}</figcaption><div className="segmentation-preview-image relative w-full bg-canvas">{snapshot && <>{name !== '分割' && <img src={snapshot.image} alt={`分割${name}快照`} draggable={false} className="absolute inset-0 size-full object-contain" />}{name !== '原图' && <img src={snapshot.result.maskImage} alt={name === '分割' ? '分割掩码' : '同帧分割叠加'} draggable={false} className={`absolute inset-0 size-full object-contain ${name === '叠加' ? 'opacity-60' : ''}`} />}</>}</div></figure>)}</div>
        <div className="px-2 py-1 text-dim">{preview.running ? '运行中' : '已停止'}{snapshot?.result.empty ? <span className="ml-2">未识别到目标</span> : null}{snapshot ? <span className="ml-2 tabular-nums">{Math.round(snapshot.result.ms)} ms</span> : null}</div>
        {status && !model ? <p role="alert" className="px-2 py-1 text-err">没有可用的{config.mode === 'semantic' ? '语义' : 'YOLOE'}模型</p> : null}
        {(storageError || statusError || error || preview.error) && <p role="alert" className="px-2 py-1 text-err">{storageError || statusError || error || preview.error}</p>}
      </div></div>
      <input ref={upload} type="file" accept="image/*" aria-label="上传分割参考图" className="hidden" onChange={event => {
        const file = event.target.files?.[0]; event.target.value = ''; if (!file) return;
        setEditingExclusion(false);
        if (file.size > 20 * 1024 * 1024) { setError('参考图不能超过 20 MB'); return; }
        const token = generation.current;
        const reader = new FileReader();
        reader.onload = () => { if (typeof reader.result !== 'string') return; void loadImage(reader.result).then(source => { if (token === generation.current) setSample(source); }).catch(reason => { if (token === generation.current) setError(messageOf(reason)); }); };
        reader.onerror = () => { if (token === generation.current) setError('参考图读取失败'); }; reader.readAsDataURL(file);
      }} />
    </section>}
    {sample && active && open && <SegmentationSampleEditor source={sample} exclusion={editingExclusion} regions={editingExclusion ? config.exclusions : []} onClose={() => setSample(null)} onSave={rect => { if (editingExclusion) { setConfig(value => ({ ...value, exclusions: [...(value.exclusions ?? []), rect].slice(0, 32) })); } else { setConfig(value => ({ ...value, examples: [...value.examples, { label: sampleLabel.trim(), rect, image: sample.image }] })); setSample(null); } }} />}
  </div>;
}
