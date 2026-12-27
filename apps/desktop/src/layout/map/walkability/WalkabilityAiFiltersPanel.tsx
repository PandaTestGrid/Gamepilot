import {useEffect,useRef,useState} from 'react';
import {Scan,Sparkles,Loader2} from 'lucide-react';
import {ChatComposer} from '@/layout/ai/composer/ChatComposer';
import {MessageView} from '@/layout/ai/messages/AiChatMessage';
import {useAiModelsStore} from '@/stores/aiModels.store';
import type {WalkabilityFilterConfig} from '@/lib/rpc/nav-walkability';
import type {ChatMessage} from '@/stores/chat.store';
import {runWalkabilityChat} from './walkability-chat-runtime';
import {WalkabilityProcessingCard} from './WalkabilityProcessingCard';
import {filterComparison} from './walkability-ai-filters';
import {messageOf} from '@/lib/errors';
import {NAV_BUTTON} from '../../nav-common/navigation-theme';
type Region={x:number;y:number;width:number;height:number};
export function WalkabilityAiFiltersPanel({source,mask,width,height,disabled,onPreview,region,onSelectRegion,onFullMap}:{source:string|null;mask:string|null;width:number;height:number;disabled:boolean;onPreview:(config:WalkabilityFilterConfig,signal?:AbortSignal)=>Promise<{content:string;image?:string}>;region?:Region;onSelectRegion?:()=>void;onFullMap?:()=>void}){
  const models=useAiModelsStore(state=>state.models);
  const setActive=useAiModelsStore(state=>state.setActive);
  const model=useAiModelsStore(state=>state.models.find(item=>item.id===state.activeId)??state.models[0]);
  const [consent,setConsent]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [instruction,setInstruction]=useState('去除零散噪声，修补细小裂缝，保留桥梁和窄路');
  const [messages,setMessages]=useState<ChatMessage[]>([]);
  const [phase,setPhase]=useState('');
  const abort=useRef<AbortController|null>(null);
  useEffect(()=>{let active=true;queueMicrotask(()=>{if(active){setConsent(false);setBusy(false);setError('');setPhase('');}});return()=>{active=false;abort.current?.abort();};},[source,model,width,height,region]);
  const run=async()=>{
    if(!source||!mask||!consent||disabled||busy||!instruction.trim())return;
    if(region&&region.width*region.height>16000000){setError('所选区域超过 1600 万像素，请缩小选区或使用全图处理');return;}
    const controller=new AbortController();abort.current=controller;setBusy(true);setError('');setPhase('准备区域图片…');
    const request=instruction.trim();setInstruction('');
    try{
      const pair=await filterComparison(source,mask,region,width,height);if(controller.signal.aborted)return;
      setPhase('模型处理中…');
      setPhase('');
      await runWalkabilityChat({text:`${request}\n处理范围：${region?JSON.stringify(region):'全图'}；原图尺寸 ${width} × ${height}；参数使用原图像素单位。`,image:pair.image,history:messages,signal:controller.signal,onMessage:message=>setMessages(current=>[...current,message]),onPatch:(id,patch)=>setMessages(current=>current.map(item=>item.id===id?{...item,...patch}:item)),execute:async config=>{if(controller.signal.aborted)throw new DOMException('已取消','AbortError');const outcome=await onPreview(config,controller.signal);if(controller.signal.aborted)throw new DOMException('已取消','AbortError');if(outcome.image&&source){const comparison=await filterComparison(source,outcome.image,region,width,height);return {...outcome,image:comparison.image};}return outcome;}});
    }catch(cause){if(!controller.signal.aborted){const text=messageOf(cause);setError(text);}}
    finally{if(abort.current===controller)setBusy(false);}
  };
  return <section aria-label="AI 蒙版对话" className="flex min-h-0 flex-1 flex-col text-badge">
    <div className="flex items-center gap-2 border-b border-line px-2 py-2"><button type="button" className={`${NAV_BUTTON} flex items-center gap-1`} disabled={busy||disabled} onClick={onSelectRegion}><Scan className="size-3.5" />框选区域</button><button type="button" className={NAV_BUTTON} disabled={busy||disabled} onClick={onFullMap}>全图</button></div>
    <span className="px-3 py-1 font-mono text-faint">{region?`${region.x}, ${region.y} · ${region.width} × ${region.height}`:`全图 · ${width} × ${height}`} px</span>
    <div role="log" aria-label="AI 处理记录" aria-live="polite" className="min-h-32 flex-1 space-y-3 overflow-y-auto px-3 py-3">{!messages.length?<div className="flex h-full min-h-40 flex-col justify-center px-3"><Sparkles className="mb-4 size-5 text-brand" /><h4 className="text-body font-medium">编辑当前地图</h4><div className="mt-4 space-y-1">{['清理零散噪点，保留窄路','修补选区内的小裂缝'].map(text=><button key={text} type="button" className="block w-full py-2 text-left text-dim hover:text-fg" onClick={()=>setInstruction(text)}>{text}</button>)}</div></div>:messages.map(item=>item.role==='tool'?<WalkabilityProcessingCard key={item.id} message={item}/>:<MessageView key={item.id} message={item} />)}{phase?<div role="status" className="flex items-center gap-2 text-dim"><Loader2 className="size-3 animate-spin" />{phase}</div>:null}</div>
    <label className="flex items-start gap-2 px-3 pb-2 text-faint"><input type="checkbox" checked={consent} disabled={disabled||busy||!source||!mask||!model} onChange={event=>setConsent(event.target.checked)} />同意发送选定原图与蒙版至外部 AI 模型</label>
    {error?<p role="alert" className="px-3 pb-2 text-failed">{error}</p>:null}
    <ChatComposer value={instruction} onChange={value=>setInstruction(value.slice(0,700))} onSend={()=>void run()} onStop={()=>{abort.current?.abort();setBusy(false);setPhase('已取消');}} busy={busy} disabled={disabled||!consent||!model} onNew={()=>{setMessages([]);setInstruction('');setError('');}} placeholder="描述要修改的地图区域…"><span className="text-[10px] text-dim">蒙版编辑</span><select aria-label="切换模型" value={model?.id??''} disabled={busy} onChange={event=>setActive(event.target.value)} className="ml-auto min-w-0 max-w-36 truncate rounded-sm border border-line bg-canvas px-1 py-0.5 text-[10px] text-dim">{models.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select></ChatComposer>
  </section>;
}
