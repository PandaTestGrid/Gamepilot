import { Sparkles, X } from 'lucide-react';
import type { WalkabilityOperation } from '@/lib/rpc/nav-walkability';
import { WalkabilityAiFiltersPanel } from './WalkabilityAiFiltersPanel';
import { MapEditorIconButton } from './MapEditorIconButton';
import { NAV_BUTTON } from '../../nav-common/navigation-theme';

export function WalkabilityAiWorkspace({ width, height, source, mask, region, disabled, pending, ready, onSelectRegion, onFullMap, onDirectProcess, onPreview, onApply, onCancel, onClose, floating=false }: {
  onSelectRegion?:()=>void;onFullMap?:()=>void;onDirectProcess?:(operations:WalkabilityOperation[],signal?:AbortSignal)=>Promise<{content:string;image?:string}>;
  source?:string|null;mask?:string|null;floating?:boolean;
  mapId: string; width: number; height: number; region?: {x:number;y:number;width:number;height:number};
  disabled: boolean; pending: boolean; ready: boolean; revision?: number;
  onPreview: (operations: WalkabilityOperation[]) => void; onApply: () => void; onCancel: () => void; onClose: () => void;
}) {
  return <aside aria-label="AI 地图助手" className={floating?'flex min-h-0 w-full flex-1 flex-col':'flex min-h-0 w-full shrink-0 flex-col border-l border-line bg-panel md:w-80'}>
    {!floating ? <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-3"><Sparkles className="size-4 text-brand" aria-hidden="true" /><h3 className="flex-1 text-body font-medium">AI 蒙版编辑</h3><MapEditorIconButton icon={X} label="收起 AI 辅助" onClick={onClose} /></header> : null}
    {pending ? <div className="border-b border-line px-3 py-2 text-badge"><p role="status" className="mb-2 text-dim">先处理当前预览</p><div className="flex gap-2"><button type="button" disabled={!ready} className={`${NAV_BUTTON} flex-1`} onClick={onApply}>保留修改</button><button type="button" className={NAV_BUTTON} onClick={onCancel}>撤回预览</button></div></div> : null}
    <WalkabilityAiFiltersPanel source={source??null} mask={mask??null} width={width} height={height} region={region} onSelectRegion={onSelectRegion} onFullMap={onFullMap} disabled={disabled||pending||!ready} onPreview={async (config,signal)=>{const operations:WalkabilityOperation[]=[{kind:'filter',config,...(region?{region}:{})}];if(onDirectProcess)return onDirectProcess(operations,signal);onPreview(operations);return {content:'处理已提交'};}} />
  </aside>;
}
