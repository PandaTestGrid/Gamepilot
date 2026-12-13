import {Check,Loader2,AlertCircle,ChevronDown} from 'lucide-react';
import type {ChatMessage} from '@/stores/chat.store';
export function WalkabilityProcessingCard({message}:{message:ChatMessage}){
  const tool=message.tool;
  if(!tool)return null;
  let result:{before?:Record<string,number>;after?:Record<string,number>;saved?:boolean}|null=null;
  try{const parsed:unknown=JSON.parse(message.text);if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed)){const value=parsed as {before?:Record<string,number>;after?:Record<string,number>};if(value.after&&['walkable','blocked','unknown'].every(key=>Number.isFinite(value.after?.[key])))result=value;}}catch{/* Plain result/error remains available in details. */}
  const Icon=tool.status==='running'?Loader2:tool.status==='error'?AlertCircle:Check;
  return <div className="rounded-sm border border-line text-badge"><header className="flex items-center gap-2 px-2 py-2"><Icon className={`size-3.5 ${tool.status==='running'?'animate-spin text-brand':tool.status==='error'?'text-failed':'text-dim'}`} /><span className="flex-1">蒙版处理</span><span className="text-faint">{tool.status==='running'?'执行中':tool.status==='error'?'失败':'草稿已更新'}</span></header>
    {tool.detail && tool.detail!==message.text?<p className="border-t border-line px-2 py-1.5 text-dim">{tool.detail}</p>:null}
    {result?.after?<dl className="grid grid-cols-3 gap-2 border-t border-line px-2 py-2">{(['walkable','blocked','unknown'] as const).map((key,index)=><div key={key}><dt className="text-faint">{['可通行','阻挡','未知'][index]}</dt><dd className="mt-1 tabular-nums">{(result.after?.[key]??0).toLocaleString()}<span className="ml-1 text-faint">({(result.after?.[key]??0)-(result.before?.[key]??0)>=0?'+':''}{(result.after?.[key]??0)-(result.before?.[key]??0)})</span></dd></div>)}</dl>:null}
    {message.error?<p role="alert" className="px-2 py-2 text-failed">{message.error}</p>:null}
    {message.text?<details className="border-t border-line px-2 py-1.5"><summary className="flex cursor-pointer items-center gap-1 text-faint"><ChevronDown className="size-3" />调试结果</summary><pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-all text-[10px] text-dim">{message.text}</pre></details>:null}
  </div>;
}
