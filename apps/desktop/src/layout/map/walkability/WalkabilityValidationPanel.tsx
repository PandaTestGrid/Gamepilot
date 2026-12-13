import { useEffect, useRef, useState } from 'react';
import { rpc } from '@/lib/rpc/transport';
import type { WalkabilityDraft } from '@/lib/rpc/nav-walkability';
import { messageOf } from '@/lib/errors';
import { NAV_BUTTON, NAV_FIELD } from '../../nav-common/navigation-theme';
export interface WalkabilityAnalysis { connectivityPreview:string; componentCount:number; pathFound:boolean; reason:string|null; route?:number[][] }
const REASONS:Record<string,string>={endpoints_required:'请选择起终点',invalid_start:'起点超出地图',invalid_end:'终点超出地图',blocked_start:'起点被阻挡',blocked_end:'终点被阻挡',disconnected:'起终点不连通',grid_blocked_start:'起点栅格被阻挡',grid_blocked_end:'终点栅格被阻挡',search_limit:'搜索超限，请增大栅格',route_limit:'路线过长，请分段',grid_disconnected:'当前栅格下不连通',invalid_route:'路线未通过安全检查'};
export function WalkabilityValidationPanel({mapId,revision,draft,disabled,onResult,picked,onPick,onPoints}:{mapId:string;revision:number;draft:WalkabilityDraft;disabled:boolean;onResult:(result:WalkabilityAnalysis|null)=>void;picked?:{target:'start'|'end';x:number;y:number};onPick?:(target:'start'|'end')=>void;onPoints?:(points:{sx:number;sy:number;ex:number;ey:number})=>void}) {
  const [points,setPoints]=useState({sx:0,sy:0,ex:0,ey:0});
  const [margin,setMargin]=useState(0),[gridSize,setGrid]=useState(4);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[result,setResult]=useState<WalkabilityAnalysis|null>(null);
  const generation=useRef(0);
  useEffect(()=>{let active=true;if(picked)queueMicrotask(()=>{if(active)setPoints(current=>picked.target==='start'?{...current,sx:picked.x,sy:picked.y}:{...current,ex:picked.x,ey:picked.y});});return()=>{active=false;};},[picked]);
  useEffect(()=>{const token=++generation.current;let active=true;queueMicrotask(()=>{if(active&&token===generation.current){setBusy(false);setResult(null);onResult(null);}});return()=>{active=false;generation.current=token+1;};},[mapId,revision,draft,points,margin,gridSize,onResult]);
  useEffect(()=>{onPoints?.(points);},[points,onPoints]);
  const analyze=async()=>{
    const token=++generation.current;setBusy(true);setError('');
    try {const value=await rpc<WalkabilityAnalysis>('nav.walkability.analyze',{id:mapId,revision,...draft,start:{x:points.sx,y:points.sy},end:{x:points.ex,y:points.ey},margin,gridSize});if(token===generation.current){setResult(value);onResult(value);}}
    catch(cause){if(token===generation.current)setError(messageOf(cause));}
    finally {if(token===generation.current)setBusy(false);}
  };
  return <section aria-label="路线验证" className="border-t border-line p-3 text-badge"><h3 className="mb-3 font-medium">路线验证</h3><fieldset disabled={disabled||busy} className="space-y-2">
    {onPick?<div className="flex gap-2"><button type="button" className={`${NAV_BUTTON} flex-1`} onClick={()=>onPick('start')}>点选起点</button><button type="button" className={`${NAV_BUTTON} flex-1`} onClick={()=>onPick('end')}>点选终点</button></div>:null}
    <div className="grid grid-cols-2 gap-2">{(['sx','sy','ex','ey'] as const).map((key,index)=><label key={key} className="flex items-center gap-1"><span className="w-12 shrink-0">{['起点 X','起点 Y','终点 X','终点 Y'][index]}</span><input aria-label={['起点 X','起点 Y','终点 X','终点 Y'][index]} className={`${NAV_FIELD} min-w-0 w-full`} type="number" min={0} value={points[key]} onChange={event=>{const value=Number(event.target.value);if(Number.isSafeInteger(value)&&value>=0)setPoints(current=>({...current,[key]:value}));}} /></label>)}</div>
    {([['安全距离',margin,setMargin,64],['寻路栅格',gridSize,setGrid,32]] as const).map(([label,value,setValue,max])=><label key={label} className="flex items-center gap-2"><span className="flex-1">{label}</span><input aria-label={label} className={`${NAV_FIELD} w-20`} type="number" min={label==='寻路栅格'?1:0} max={max} value={value} onChange={event=>{const next=Number(event.target.value);if(Number.isInteger(next)&&next>=(label==='寻路栅格'?1:0)&&next<=max)setValue(next);}} /><span>px</span></label>)}
    <button type="button" className={`${NAV_BUTTON} w-full`} onClick={()=>void analyze()}>检查连通性与路线</button>
  </fieldset>{busy?<p role="status" className="pt-2 text-dim">检查中…</p>:null}{error?<p role="alert" className="pt-2 text-failed">{error}</p>:null}{result?<div role="status" className="pt-2">{result.componentCount} 个连通区 · {result.pathFound?'路线可达':REASONS[result.reason??'']??result.reason}</div>:null}</section>;
}
