import { useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import type { WalkabilityFilterConfig } from '@/lib/rpc/nav-walkability';
import { NAV_BUTTON, NAV_FIELD } from '../../nav-common/navigation-theme';

const DEFAULT: WalkabilityFilterConfig = {medianRadius:0,openRadius:0,closeRadius:0,minWalkableArea:0,minBlockedArea:0,fillHoleArea:0,erodeRadius:0};
const FIELDS = [
  ['medianRadius','中值去噪半径',3,'px'], ['openRadius','开运算半径',16,'px'], ['closeRadius','闭运算半径',16,'px'],
  ['minWalkableArea','移除小通行块',1000000,'px²'], ['minBlockedArea','移除小障碍块',1000000,'px²'],
  ['fillHoleArea','填充小孔洞',1000000,'px²'], ['erodeRadius','通行区收缩',64,'px'],
] as const;
export function WalkabilityFiltersPanel({disabled,pending,busy,onPreview,onApply,onCancel}: {
  disabled:boolean;pending:boolean;busy:boolean;onPreview:(config:WalkabilityFilterConfig)=>void;onApply:()=>void;onCancel:()=>void;
}) {
  const [config,setConfig] = useState(DEFAULT);
  const changed = Object.values(config).some(value=>value>0);
  return <section aria-label="通行图处理" className="border-t border-line p-3 text-badge">
    <h3 className="mb-3 flex items-center gap-2 font-medium"><SlidersHorizontal className="size-3.5" />通行图处理</h3>
    <fieldset disabled={disabled||pending||busy} className="space-y-2">
      {FIELDS.map(([key,label,max,unit])=><label key={key} className="flex items-center gap-2"><span className="flex-1">{label}</span><input aria-label={label} className={`${NAV_FIELD} w-20`} type="number" min={0} max={max} value={config[key]} onChange={event=>{const value=Number(event.target.value);if(Number.isSafeInteger(value)&&value>=0&&value<=max)setConfig(current=>({...current,[key]:value}));}} /><span className="w-5 text-dim">{unit}</span></label>)}
      <div className="flex gap-2 pt-2"><button type="button" disabled={!changed} className={`${NAV_BUTTON} flex-1`} onClick={()=>onPreview(config)}>预览通行处理</button><button type="button" className={NAV_BUTTON} onClick={()=>setConfig(DEFAULT)}>重置</button></div>
    </fieldset>
    {pending?<div className="mt-2 flex gap-2"><button type="button" className={`${NAV_BUTTON} flex-1 text-brand`} disabled={busy} onClick={onApply}>应用通行处理</button><button type="button" className={NAV_BUTTON} onClick={onCancel}>取消处理预览</button></div>:null}
  </section>;
}
