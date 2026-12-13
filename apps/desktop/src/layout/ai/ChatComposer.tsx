import {Send,Square,Plus} from 'lucide-react';
import type {ReactNode} from 'react';
/** Shared session composer. Scope-specific attachment/permissions live in slots. */
export function ChatComposer({value,onChange,onSend,onStop,busy,disabled,onNew,children,placeholder='发消息…'}:{value:string;onChange:(value:string)=>void;onSend:()=>void;onStop:()=>void;busy:boolean;disabled?:boolean;onNew?:()=>void;children?:ReactNode;placeholder?:string}){
  return <div className="shrink-0 px-2 pb-2"><div className="rounded-lg border border-line bg-raised/20 px-2 py-1.5 focus-within:border-brand/70">
    <textarea aria-label="AI 处理要求" value={value} rows={2} placeholder={placeholder} spellCheck={false} disabled={busy} onChange={event=>onChange(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing){event.preventDefault();if(!disabled&&!busy&&value.trim())onSend();}}} className="max-h-32 min-h-[36px] w-full resize-none bg-transparent text-badge text-fg outline-none placeholder:text-faint" />
    <div className="mt-1 flex flex-wrap items-center gap-1.5">{onNew?<button type="button" aria-label="新对话" title="新对话" disabled={busy} onClick={onNew} className="flex size-6 shrink-0 items-center justify-center rounded-full border border-line text-dim hover:bg-raised hover:text-fg"><Plus className="size-3.5" /></button>:null}{children}
    {busy?<button type="button" aria-label="停止处理" title="停止处理" onClick={onStop} className="ml-auto flex size-7 shrink-0 items-center justify-center rounded-full border border-line text-dim hover:text-fg"><Square className="size-3 fill-current" /></button>:<button type="button" aria-label="发送并处理" title="发送并处理" disabled={disabled||!value.trim()} onClick={onSend} className="ml-auto flex size-7 shrink-0 items-center justify-center rounded-full bg-brand text-canvas hover:opacity-90 disabled:opacity-40"><Send className="size-3.5" /></button>}
    </div></div></div>;
}
