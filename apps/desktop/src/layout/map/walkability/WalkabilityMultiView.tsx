import { useCallback, useRef, useState, type PointerEvent } from 'react';
import { Maximize2, Minimize2, ZoomIn, ZoomOut, Scan } from 'lucide-react';
import { MapEditorIconButton } from './MapEditorIconButton';
import { WalkabilityCanvasControls } from './walkability-canvas-controls';
import { WalkabilityEditorCanvas, type WalkabilityCamera, type WalkabilityEditorCanvasProps, type WalkabilityView } from './walkability-editor-canvas';

export interface WalkabilityMultiViewProps extends Omit<WalkabilityEditorCanvasProps, 'view' | 'mask' | 'onViewportSize' | 'hideControls'> {
  readonly views: WalkabilityView[];
  readonly mask: string | null;
  readonly binaryMask?: string | null;
}
const labels: Record<WalkabilityView, string> = { original: '原图', mask: '通行蒙版', overlay: '叠加' };
const clamp = (value: number) => Math.max(20, Math.min(80, value));
type Split = 'rows' | 'columns';

/** Uncontrolled views retain independent cameras; a host camera is always authoritative. */
export function WalkabilityMultiView({ views, mask, binaryMask, camera: controlledCamera, onCameraChange, fixedFit, ...props }: WalkabilityMultiViewProps) {
  const root = useRef<HTMLDivElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const [drawing, setDrawing] = useState(false);
  const [rowPercent, setRowPercent] = useState(55);
  const [columnPercent, setColumnPercent] = useState(50);
  const [mainView, setMainView] = useState<WalkabilityView>('overlay');
  const [maximized, setMaximized] = useState<WalkabilityView | null>(null);
  const [cameras,setCameras]=useState<Partial<Record<WalkabilityView,WalkabilityCamera>>>({});
  const [activeView,setActiveView]=useState<WalkabilityView>('overlay');
  const [sizes, setSizes] = useState<Partial<Record<WalkabilityView, { width: number; height: number }>>>({});
  const drag = useRef<{ id: number; axis: Split; start: number; percent: number; extent: number } | null>(null);
  const uniqueViews = [...new Set(views)];
  const allThree = uniqueViews.length === 3;
  const ordered = allThree ? [mainView, ...(['original', 'mask', 'overlay'] as const).filter(view => view !== mainView)] : uniqueViews;
  const visible = maximized && uniqueViews.includes(maximized) ? [maximized] : ordered;
  const fitFor=(view:WalkabilityView)=>{const size=sizes[view]??{width:800,height:500};return fixedFit??Math.max(0.001,Math.min((size.width-24)/props.width,(size.height-24)/props.height));};
  const cameraFor=(view:WalkabilityView)=>controlledCamera??cameras[view]??{scale:fitFor(view),centerX:props.width/2,centerY:props.height/2};
  const changeViewCamera=(view:WalkabilityView,next:WalkabilityCamera)=>{if(!controlledCamera)setCameras(current=>({...current,[view]:next}));onCameraChange?.(next);};
  const selected=visible.includes(activeView)?activeView:visible[0]??'overlay';
  const camera=cameraFor(selected),fit=fitFor(selected);
  const changeCamera=(next:WalkabilityCamera)=>changeViewCamera(selected,next);
  const reportSize = useCallback((view: WalkabilityView, size: { width: number; height: number }) => {
    setSizes(previous => previous[view]?.width === size.width && previous[view]?.height === size.height ? previous : { ...previous, [view]: size });
  }, []);
  const sizeOriginal = useCallback((size: { width: number; height: number }) => reportSize('original', size), [reportSize]);
  const sizeMask = useCallback((size: { width: number; height: number }) => reportSize('mask', size), [reportSize]);
  const sizeOverlay = useCallback((size: { width: number; height: number }) => reportSize('overlay', size), [reportSize]);
  const sizeCallbacks = { original: sizeOriginal, mask: sizeMask, overlay: sizeOverlay };
  const setSplit = (axis: Split, value: number) => { (axis === 'rows' ? setRowPercent : setColumnPercent)(clamp(value)); };
  const resize = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.id !== event.pointerId || drawing) return;
    setSplit(current.axis, current.percent + ((current.axis === 'rows' ? event.clientY : event.clientX) - current.start) / current.extent * 100);
  };
  const finishResize = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const separator = (axis: Split) => {
    const horizontal = axis === 'rows';
    const percent = horizontal ? rowPercent : columnPercent;
    return <div role="separator" aria-label={horizontal ? '调整视图高度' : '调整视图宽度'} aria-orientation={horizontal ? 'horizontal' : 'vertical'} aria-valuemin={20} aria-valuemax={80} aria-valuenow={percent} aria-disabled={drawing} tabIndex={0}
      className={`relative z-20 shrink-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${horizontal ? 'h-px cursor-row-resize' : 'w-px cursor-col-resize'} bg-line`}
      style={{ touchAction: 'none' }} onPointerDown={event => {
        if (drawing || event.button !== 0) return;
        const bounds = (horizontal || visible.length === 2 ? root : bottom).current?.getBoundingClientRect();
        
        event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, axis, start: horizontal ? event.clientY : event.clientX, percent, extent: Math.max(1, (horizontal ? bounds?.height ?? 500 : bounds?.width ?? 800) - 1) };
      }} onPointerMove={resize} onPointerUp={finishResize} onPointerCancel={finishResize} onLostPointerCapture={finishResize}
      onKeyDown={event => {
        if (drawing) return;
        const decrease = horizontal ? 'ArrowUp' : 'ArrowLeft', increase = horizontal ? 'ArrowDown' : 'ArrowRight';
        if (![decrease, increase, 'Home', 'End'].includes(event.key)) return;
        event.preventDefault(); 
        setSplit(axis, event.key === 'Home' ? 20 : event.key === 'End' ? 80 : percent + (event.key === increase ? 5 : -5));
      }}>
      <span aria-hidden="true" className={`absolute ${horizontal ? '-top-0.5 h-[5px] w-full' : '-left-0.5 h-full w-[5px]'}`} />
    </div>;
  };
  const pane = (view: WalkabilityView) => <section onPointerDownCapture={()=>setActiveView(view)} onFocusCapture={()=>setActiveView(view)} key={view} aria-label={labels[view]} data-view={view} className="group relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
    <WalkabilityEditorCanvas {...props} onDrawing={value => { setDrawing(value); props.onDrawing?.(value); }} view={view} mask={view === 'mask' ? binaryMask ?? mask : mask} camera={cameraFor(view)} onCameraChange={next=>changeViewCamera(view,next)} fixedFit={fitFor(view)} hideControls onViewportSize={sizeCallbacks[view]} />
    <div className="absolute left-8 top-6 z-10 flex items-center gap-1 bg-canvas/90 text-badge text-dim" onPointerDown={event => event.stopPropagation()}>
      {allThree && visible.length === 3 && view === mainView ? <select aria-label="主视图" value={mainView} disabled={drawing} className="bg-transparent px-1 py-0.5 outline-offset-2" onChange={event => {  setMainView(event.target.value as WalkabilityView); }}>
        {(['overlay', 'original', 'mask'] as const).map(option => <option key={option} value={option}>{labels[option]}</option>)}
      </select> : <span className="px-1 py-0.5">{labels[view]}</span>}
    </div>
    <div className="absolute right-2 top-6 z-10 flex bg-canvas/90 opacity-0 focus-within:opacity-100 group-hover:opacity-100" onPointerDown={event => event.stopPropagation()}>
      <MapEditorIconButton icon={ZoomOut} label={`缩小${labels[view]}`} disabled={drawing} onClick={()=>changeViewCamera(view,{...cameraFor(view),scale:Math.max(fitFor(view)*0.1,cameraFor(view).scale/1.25)})}/>
      <MapEditorIconButton icon={ZoomIn} label={`放大${labels[view]}`} disabled={drawing} onClick={()=>changeViewCamera(view,{...cameraFor(view),scale:Math.min(fitFor(view)*64,cameraFor(view).scale*1.25)})}/>
      <MapEditorIconButton icon={Scan} label={`适合窗口${labels[view]}`} disabled={drawing} onClick={()=>changeViewCamera(view,{scale:fitFor(view),centerX:props.width/2,centerY:props.height/2})}/>
      <MapEditorIconButton icon={maximized === view ? Minimize2 : Maximize2} label={maximized === view ? '还原视图' : `最大化${labels[view]}`} disabled={drawing} onClick={() => {  setMaximized(current => current === view ? null : view); }} />
    </div>
  </section>;
  const stacked = visible.length === 3;
  return <div data-testid="walkability-multi-view" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
    <div ref={root} data-testid="walkability-pane-layout" className={`flex min-h-0 min-w-0 flex-1 overflow-hidden ${stacked ? 'flex-col' : ''}`}>
      {stacked ? <>
        <div className="flex min-h-0 min-w-0" style={{ flex: `${rowPercent} 1 0%` }}>{pane(visible[0]!)}</div>
        {separator('rows')}
        <div ref={bottom} data-testid="walkability-secondary-panes" className="flex min-h-0 min-w-0" style={{ flex: `${100 - rowPercent} 1 0%` }}>
          <div className="flex min-h-0 min-w-0" style={{ flex: `${columnPercent} 1 0%` }}>{pane(visible[1]!)}</div>
          {separator('columns')}
          <div className="flex min-h-0 min-w-0" style={{ flex: `${100 - columnPercent} 1 0%` }}>{pane(visible[2]!)}</div>
        </div>
      </> : visible.length === 2 ? <>
        <div className="flex min-h-0 min-w-0" style={{ flex: `${columnPercent} 1 0%` }}>{pane(visible[0]!)}</div>
        {separator('columns')}
        <div className="flex min-h-0 min-w-0" style={{ flex: `${100 - columnPercent} 1 0%` }}>{pane(visible[1]!)}</div>
      </> : visible.map(pane)}
    </div>
    <WalkabilityCanvasControls width={props.width} height={props.height} scale={camera.scale} disabled={drawing} hideLegend={props.hideLegend}
      onZoomOut={() => changeCamera({ ...camera, scale: Math.max(fit * 0.1, camera.scale / 1.25) })}
      onZoomIn={() => changeCamera({ ...camera, scale: Math.min(fit * 64, camera.scale * 1.25) })}
      onFit={() => changeCamera({ scale: fit, centerX: props.width / 2, centerY: props.height / 2 })} />
  </div>;
}
