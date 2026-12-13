import { useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { AppPicker } from './AppPicker';

export function AppStepFields({ params, onPatch, compact = false }: {
  params: Record<string, unknown>; onPatch: (patch: Record<string, unknown>) => void; compact?: boolean;
}): ReactNode {
  const saved = typeof params.identifier === 'string' ? params.identifier : '';
  const [edit, setEdit] = useState<{ base: string; value: string } | null>(null);
  const value = edit?.base === saved ? edit.value : saved;
  const field = 'nodrag nopan h-6 w-full min-w-0 rounded-sm border border-line bg-canvas px-1.5 text-fg focus:border-brand focus:outline-none';
  return <div data-testid="app-step-fields" className={cn('nodrag nopan space-y-1.5 text-badge', compact && 'text-[11px]')}
    onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
    <div className="flex items-center gap-1.5">
      <span className="shrink-0 text-faint">操作</span>
      <div role="group" aria-label="应用操作" className="flex min-w-0 flex-1 gap-0.5 rounded-sm border border-line bg-canvas p-0.5">
        {([['launch', '启动'], ['stop', '关闭'], ['restart', '重启']] as const).map(([operation, label]) => <button
          key={operation} type="button" aria-pressed={(params.operation ?? 'launch') === operation}
          onClick={() => onPatch({ operation })}
          className={cn('h-5 min-w-0 flex-1 rounded-sm border border-transparent px-1 text-badge focus-visible:outline-1 focus-visible:outline-brand',
            (params.operation ?? 'launch') === operation ? 'border-brand/60 bg-brand/15 text-brand' : 'text-dim hover:bg-raised hover:text-fg')}
        >{label}</button>)}
      </div>
    </div>
    <div className="space-y-0.5"><span className="text-faint">应用</span>
      <AppPicker identifier={saved} appName={typeof params.appName === 'string' ? params.appName : ''} onSelect={(identifier, name) => { setEdit(null); onPatch({ identifier, appName: name || '' }); }} />
    </div>
    <label className="block space-y-0.5"><span className="text-faint">包名 / Bundle ID</span>
      <input aria-label="应用标识" placeholder="com.example.app" value={value} onChange={(event) => setEdit({ base: saved, value: event.target.value })}
        onBlur={() => { setEdit(null); if (value !== saved) onPatch({ identifier: value.trim(), appName: '' }); }} className={field} />
    </label>
    {(params.operation === 'stop' || params.operation === 'restart') && <p className="text-faint">关闭会终止设备上该应用的所有窗口</p>}
  </div>;
}
