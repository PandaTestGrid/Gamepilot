import { Image as ImageIcon, Contrast, Layers, Hand, Paintbrush, RectangleHorizontal, Undo2, Redo2, Columns2, Sparkles } from 'lucide-react';
import { MapEditorIconButton, MapEditorDivider } from './MapEditorIconButton';
import { useEffect, useId, useRef, useState } from 'react';
import { messageOf } from '@/lib/errors';
import { DEFAULT_NAV_PROCESSING, navMapPreset, type NavProcessing } from '@/lib/rpc/nav';
import type { WalkabilityState } from '@/lib/rpc/nav-walkability';
import {MapAiFloatingWindow} from './MapAiFloatingWindow';
import { WalkabilityAiWorkspace } from './WalkabilityAiWorkspace';
import { WalkabilityValidationPanel, type WalkabilityAnalysis } from './WalkabilityValidationPanel';
import { WalkabilityFiltersPanel } from './WalkabilityFiltersPanel';
import { ImageProcessingPanel } from '../image/ImageProcessingPanel';
import { NAV_BUTTON, NAV_FIELD } from '../../nav-common/navigation-theme';
import {WalkabilityMultiView} from './WalkabilityMultiView';
import { WalkabilityEditorCanvas, type WalkabilityCamera, type WalkabilityEditorCanvasProps, type WalkabilityTool, type WalkabilityView } from './walkability-editor-canvas';
import { useWalkabilitySession } from './walkability-editor-session';

export interface WalkabilityEditorProps {
  readonly mapId: string;
  readonly width: number;
  readonly height: number;
  readonly originalImage: string | null;
  readonly embedded?: boolean;
  readonly camera?: WalkabilityCamera;
  readonly onCameraChange?: (camera: WalkabilityCamera) => void;
  readonly onClose: () => void;
  readonly onSaved: (mapId: string) => void | Promise<void>;
  readonly onState?: (dirty: boolean, busy: boolean) => void;
  readonly onSaveReady?: (save:(()=>Promise<boolean>)|null)=>void;
}
/** A keyed session prevents responses for the previous map from mutating the active editor. */
export function WalkabilityEditor(props: WalkabilityEditorProps) {
  return <WalkabilityEditorSession key={props.mapId} {...props} />;
}
function WalkabilityEditorSession({ mapId, width, height, originalImage, embedded = false, camera, onCameraChange, onClose, onSaved, onState, onSaveReady }: WalkabilityEditorProps) {
  const processingId = useId();
  const session = useWalkabilitySession(mapId, onSaved);
  const [aiOpen, setAiOpen] = useState(false);
  const [processingTab,setProcessingTab]=useState<'image'|'mask'>('image');
  const [selectingAiRegion,setSelectingAiRegion]=useState(false);
  const [aiRegion,setAiRegion]=useState<{x:number;y:number;width:number;height:number}>();
  const [analysis,setAnalysis] = useState<WalkabilityAnalysis|null>(null);
  const [pickTarget,setPickTarget] = useState<'start'|'end'|null>(null);
  const [routePoints,setRoutePoints]=useState<{sx:number;sy:number;ex:number;ey:number}>();
  const [picked,setPicked] = useState<{target:'start'|'end';x:number;y:number}>();
  const liveSession = useRef(session);
  useEffect(() => { liveSession.current = session; }, [session]);
  const drawingRef = useRef(false);
  useEffect(()=>{onSaveReady?.(async()=> !drawingRef.current && Boolean(await liveSession.current.save()));return()=>onSaveReady?.(null);},[onSaveReady]);
  const presetAlive = useRef(false);
  const [presetBusy, setPresetBusy] = useState(false);
  const [presetError, setPresetError] = useState('');
  useEffect(() => { presetAlive.current = true; return () => { presetAlive.current = false; }; }, []);
  const previewProcessing=(next:NavProcessing,useRegion=regional,nextRegion=region)=>{if(useRegion&&(nextRegion.x<0||nextRegion.y<0||nextRegion.width<=0||nextRegion.height<=0||nextRegion.x+nextRegion.width>width||nextRegion.y+nextRegion.height>height||nextRegion.width*nextRegion.height>16_000_000))return;setView('overlay');session.commit({...session.draft,candidate:{processing:next,walkableThreshold:128,...(useRegion?{region:nextRegion}:{})}});};
  const autoPreset = async () => {
    setPresetBusy(true); setPresetError('');
    try { const result = await navMapPreset(mapId, 'auto'); if (presetAlive.current) { setProcessing(result.processing); previewProcessing(result.processing); } }
    catch (cause) { if (presetAlive.current) setPresetError(messageOf(cause)); }
    finally { if (presetAlive.current) setPresetBusy(false); }
  };
  const [tool, setTool] = useState<WalkabilityTool>('pan');
  const [views,setViews]=useState<WalkabilityView[]>(['original', 'mask', 'overlay']);
  const setView=(view:WalkabilityView)=>setViews(current=>current.length===1&&current[0]==='original'?[view]:current);
  const [state, setState] = useState<WalkabilityState>(2);
  const [brushSize, setBrushSize] = useState(24);
  const [drawing, setDrawing] = useState(false);
  const [processing, setProcessing] = useState<NavProcessing>({ ...DEFAULT_NAV_PROCESSING, grayscale: true, threshold: 128 });
  const [finishing, setFinishing] = useState(false);
  const finishLock = useRef(false);
  const [regional, setRegional] = useState(false);
  const [region, setRegion] = useState({ x: 0, y: 0, width: Math.min(width, 4000), height: Math.min(height, 4000) });
  const validRegion = region.x >= 0 && region.y >= 0 && region.width > 0 && region.height > 0 && region.x + region.width <= width && region.y + region.height <= height && region.width * region.height <= 16_000_000;
  const disabled = session.loading || finishing || presetBusy || !session.base;
  const busy = session.busy || drawing || presetBusy;
  const initializedProcessing=useRef(false);
  useEffect(()=>{if(!session.base||initializedProcessing.current)return;initializedProcessing.current=true;if(session.base.saved)return;queueMicrotask(()=>{if(presetAlive.current){const current=liveSession.current;current.commit({...current.draft,candidate:{processing:{...DEFAULT_NAV_PROCESSING,grayscale:true,threshold:128},walkableThreshold:128}});}});},[session.base]);
  useEffect(() => { onState?.(session.dirty || drawing, busy); }, [session.dirty, drawing, busy, onState]);
  useEffect(() => {
    if (!session.dirty && !drawing) return;
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', prevent); return () => window.removeEventListener('beforeunload', prevent);
  }, [session.dirty, drawing]);
  const close = async () => {
    if (drawing || session.loading || finishLock.current || presetBusy) return;
    if (session.pending) { setPresetError('请先应用或取消当前预览'); return; }
    finishLock.current = true; setFinishing(true);
    try { if (await session.save() && presetAlive.current) onClose(); }
    finally { finishLock.current = false; if (presetAlive.current) setFinishing(false); }
  };
  const canvasProps: Omit<WalkabilityEditorCanvasProps, 'view' | 'mask'> = {
    width, height, originalImage, camera, onCameraChange,
    optimisticOperations: session.optimisticOperations,
    selectingRegion: selectingAiRegion, selectedRegion: aiRegion,
    onRegion: region => { setAiRegion(region); setSelectingAiRegion(false); },
    onPick: pickTarget ? point => { setPicked({ ...point, target: pickTarget }); setPickTarget(null); } : undefined,
    route: analysis?.route, endpoints: routePoints, tool, state, brushSize,
    disabled: disabled || !!session.pending, onDrawing: value => { drawingRef.current = value; setDrawing(value); },
    onOperation: operation => session.commit({ ...session.draft, operations: [...session.draft.operations, operation] }),
  };
  const mask = analysis?.connectivityPreview ?? session.preview?.preview ?? null;
  return <section aria-label="通行蒙版编辑器" data-embedded={embedded || undefined} className={embedded ? 'absolute inset-0 z-20 flex min-h-0 min-w-0 flex-col bg-canvas/95 text-fg' : 'relative flex min-h-0 min-w-0 flex-1 flex-col bg-panel text-fg'} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); void close(); } }}>
    <header className={embedded ? 'flex min-h-8 shrink-0 items-center gap-0.5 overflow-x-auto whitespace-nowrap border-b border-line bg-panel/95 px-2 py-0.5 [&>*]:shrink-0 [&_button]:h-6 [&_button]:text-badge' : 'flex min-h-10 shrink-0 items-center gap-1 overflow-x-auto whitespace-nowrap border-b border-line px-2 py-1 [&>*]:shrink-0'}>
      <h2 className="mr-2 text-body font-medium">通行区域</h2>
      <MapEditorDivider /><div role="group" aria-label="蒙版视图" className="flex gap-0.5">{(['original', 'mask', 'overlay', 'comparison'] as const).map((item, index) => <MapEditorIconButton key={item} icon={[ImageIcon, Contrast, Layers, Columns2][index]!} label={['原图', '蒙版', '叠加', '对比'][index]!} active={item === 'comparison' ? views.length === 3 : views.includes(item)} disabled={drawing || finishing} onClick={() => setViews(current => item === 'comparison' ? ['original', 'mask', 'overlay'] : current.includes(item) ? current.length > 1 ? current.filter(view => view !== item) : current : [...current, item])} />)}</div>
      <MapEditorDivider /><MapEditorIconButton icon={Sparkles} label="AI 辅助" active={aiOpen} onClick={() => setAiOpen(value => !value)} />
      <MapEditorDivider />
        <div role="toolbar" aria-label="蒙版工具" className="flex shrink-0 items-center gap-1 text-badge">
          {(['pan', 'brush', 'rect'] as const).map((item, index) => <MapEditorIconButton key={item} icon={[Hand, Paintbrush, RectangleHorizontal][index]!} label={['平移', '画笔', '矩形'][index]!} active={tool === item} disabled={disabled || drawing || !!session.pending} onClick={() => setTool(item)} />)}<MapEditorDivider />
          <select aria-label="标记状态" className={NAV_FIELD} disabled={disabled || drawing || !!session.pending} value={state} onChange={event => setState(Number(event.target.value) as WalkabilityState)}><option value={2}>可通行</option><option value={1}>阻挡</option><option value={0}>未知</option></select>
          <label className="flex items-center gap-1 text-dim">笔径<input aria-label="笔径（原图像素）" className={`${NAV_FIELD} w-16`} type="number" min={1} max={512} value={brushSize} disabled={drawing} onChange={event => { const value = Number(event.target.value); if (Number.isInteger(value) && value >= 1 && value <= 512) setBrushSize(value); }} /><span>px</span></label>
          <MapEditorDivider /><MapEditorIconButton icon={Undo2} label="撤销" disabled={disabled || drawing || !!session.pending || !session.canUndo} onClick={session.undo} />
          <MapEditorIconButton icon={Redo2} label="重做" disabled={disabled || drawing || !!session.pending || !session.canRedo} onClick={session.redo} />
        </div>
      <span role="status" className="ml-auto text-badge text-dim">{session.loading ? '加载中…' : session.saving ? '自动保存中…' : session.error ? '同步失败' : session.dirty ? '等待同步…' : session.busy ? '更新中…' : session.base?.saved ? `已保存 · r${session.base.revision}` : '未创建'}</span>
      
      <button type="button" className={NAV_BUTTON} disabled={drawing || session.loading || finishing || !!session.pending} onClick={() => void close()}>{finishing ? '同步中…' : '完成'}</button>
    </header>
    {session.error ? <div className="flex items-center gap-2 border-b border-line p-2"><p role="alert" className="min-w-0 break-words text-badge text-failed">{session.error}</p>{!session.base ? <button className={NAV_BUTTON} onClick={session.reload} disabled={session.loading}>重试</button> : null}</div> : null}
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {embedded && views.length === 1 ? <WalkabilityEditorCanvas {...canvasProps} view={views[0]!} mask={views[0] === 'mask' ? session.preview?.binaryPreview ?? mask : mask} hideControls={false} /> : <WalkabilityMultiView {...canvasProps} views={views} binaryMask={session.preview?.binaryPreview ?? null} mask={mask} />}
      {aiOpen ? <MapAiFloatingWindow onClose={()=>setAiOpen(false)}><WalkabilityAiWorkspace floating onSelectRegion={()=>{setSelectingAiRegion(true);setPickTarget(null);}} onFullMap={()=>{setAiRegion(undefined);setSelectingAiRegion(false);}} onDirectProcess={async (operations,signal)=>{const current=liveSession.current;if(current.pending||current.saving)throw new Error('请先处理当前预览');setAnalysis(null);setView('overlay');const result=await current.processDraft({...current.draft,operations:[...current.draft.operations,...operations]},signal);return {content:JSON.stringify({status:'已更新草稿',saved:false,before:current.preview?.counts,after:result.counts}),image:result.binaryPreview};}} source={originalImage} mask={session.preview?.binaryPreview??null} mapId={mapId} width={width} height={height} region={aiRegion} disabled={disabled || drawing} pending={!!session.pending} ready={!busy} revision={session.base?.revision} onClose={() => setAiOpen(false)} onPreview={operations => {
        const current = liveSession.current;
        if (!operations.length || current.pending || current.saving) return;
        setView('overlay');
        current.setPending({ ...current.draft, operations: [...current.draft.operations, ...operations] });
      }} onApply={() => { if (session.pending && !busy) { session.commit(session.pending); } }} onCancel={() => { session.setPending(null); }} /></MapAiFloatingWindow> : null}
      </div>
      <aside aria-label="蒙版处理" className="max-h-[50vh] w-full shrink-0 overflow-y-auto border-l border-line md:max-h-none md:w-64">
        <details className="border-b border-line"><summary className="cursor-pointer px-3 py-2 text-badge text-dim hover:text-fg">路线验证</summary>{session.base ? <WalkabilityValidationPanel mapId={mapId} revision={session.base.revision} draft={session.pending ?? session.draft} disabled={disabled || busy} picked={picked} onPoints={setRoutePoints} onPick={setPickTarget} onResult={setAnalysis} /> : null}</details>
        <div role="tablist" aria-label="处理类型" className="sticky top-0 z-10 flex border-b border-line bg-panel">{(['image','mask'] as const).map((tab,index)=><button key={tab} id={`${processingId}-tab-${tab}`} role="tab" type="button" aria-selected={processingTab===tab} aria-controls={`${processingId}-panel-${tab}`} tabIndex={processingTab===tab?0:-1} onKeyDown={event=>{if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();const next=tab==='image'?'mask':'image';setProcessingTab(next);document.getElementById(`${processingId}-tab-${next}`)?.focus();}}} onClick={()=>setProcessingTab(tab)} className={`h-9 flex-1 border-b-2 text-badge ${processingTab===tab?'border-brand text-fg':'border-transparent text-dim hover:bg-raised hover:text-fg'}`}>{['图像调整','通行处理'][index]}</button>)}</div>
        <div role="tabpanel" id={`${processingId}-panel-mask`} aria-labelledby={`${processingId}-tab-mask`} hidden={processingTab!=='mask'}><WalkabilityFiltersPanel disabled={disabled || drawing} pending={!!session.pending} busy={busy} onPreview={config => { setView('overlay'); session.setPending({ ...session.draft, operations: [...session.draft.operations, {kind:'filter',config}] }); }} onApply={() => { if(session.pending) session.commit(session.pending); }} onCancel={() => session.setPending(null)} /></div>
        <div role="tabpanel" id={`${processingId}-panel-image`} aria-labelledby={`${processingId}-tab-image`} hidden={processingTab!=='image'}>
        {presetError ? <p role="alert" className="p-2 text-badge text-failed">{presetError}</p> : null}
        <fieldset disabled={disabled || drawing || presetBusy} className="min-w-0">
          <ImageProcessingPanel processing={processing} preset="自定义" busy={disabled} onChange={patch => { const next={...processing,...patch};setProcessing(next);previewProcessing(next); }} onPreset={preset => { if (preset === '默认值') {setProcessing(DEFAULT_NAV_PROCESSING);previewProcessing(DEFAULT_NAV_PROCESSING);} else if (preset === '自动') void autoPreset(); }} />
          <div className="flex flex-col gap-2 border-t border-line p-2 text-badge">
            <label className="flex items-center gap-1"><input type="checkbox" checked={regional} onChange={event => { setRegional(event.target.checked); previewProcessing(processing,event.target.checked); }} />区域处理</label>
            {regional ? <div className="grid grid-cols-2 gap-2">{(['x', 'y', 'width', 'height'] as const).map((key, index) => <label key={key} className="flex items-center gap-1">{['X', 'Y', '宽', '高'][index]}<input aria-label={`处理区域${['X', 'Y', '宽', '高'][index]}`} className={`${NAV_FIELD} min-w-0 w-full`} type="number" value={region[key]} onChange={event => { const value = Number(event.target.value); if (Number.isSafeInteger(value)) { const next={...region,[key]:value};setRegion(next);previewProcessing(processing,regional,next); } }} /></label>)}</div> : null}
            {regional && !validRegion ? <p role="alert" className="text-failed">区域须在原图内且不超过 1600 万像素</p> : null}
          </div>
        </fieldset></div>


      </aside>
    </div>
  </section>;
}
