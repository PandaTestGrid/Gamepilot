import { useState } from 'react';
import { ChevronDown, Loader2, RefreshCw } from 'lucide-react';
import { listDeviceApps, type DeviceApp } from '@/lib/rpc/device-apps';
import { useDeviceStore } from '@/stores/device.store';

export function AppPicker({ onSelect, identifier = '', appName = '' }: { onSelect: (identifier: string, name?: string) => void; identifier?: string; appName?: string }) {
  const device = useDeviceStore((state) => state.devices.find((item) => item.id === state.activeId));
  const [open, setOpen] = useState(false);
  const [apps, setApps] = useState<readonly DeviceApp[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [loadedDevice, setLoadedDevice] = useState('');
  if (!device || !['android', 'emulator', 'ios'].includes(device.kind)) return null;
  const load = async (): Promise<void> => {
    setLoading(true); setError(''); setApps([]);
    try {
      const result = await listDeviceApps(device.id);
      setApps(result.apps); setLoadedDevice(device.id);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setLoading(false); }
  };
  return <div className="space-y-1">
    <button type="button" aria-expanded={open} onClick={() => { setOpen(!open); if (!open && loadedDevice !== device.id) void load(); }} className="flex h-6 w-full items-center justify-between rounded-sm border border-line px-1.5 text-brand hover:bg-raised">
      <span className="min-w-0 truncate" title={identifier || undefined}>{appName || (loadedDevice === device.id ? apps.find((app) => app.packageName === identifier)?.name : '') || identifier || '选择应用'}</span><ChevronDown className="size-3 shrink-0" />
    </button>
    {open && <div className="overflow-hidden rounded-sm border border-line bg-canvas">
      <div className="flex gap-1 border-b border-line bg-panel p-1"><input aria-label="搜索应用" placeholder={device.kind === 'ios' ? '搜索名称 / Bundle ID' : '搜索名称 / 包名'} value={query} onChange={(event) => setQuery(event.target.value)} className="h-6 min-w-0 flex-1 rounded-sm border border-line bg-panel px-1 text-fg outline-none focus:border-brand" />
        <button type="button" aria-label="刷新应用列表" disabled={loading} onClick={() => void load()} className="px-1 text-faint hover:text-brand">{loading ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}</button>
      </div>
      {error && <p role="alert" className="py-1 text-failed">{error}</p>}
      <div className="nowheel max-h-32 space-y-0.5 overflow-y-auto overscroll-contain p-1" role="listbox" aria-label="应用列表">
        {loadedDevice === device.id && apps.filter((app) => `${app.name ?? ''} ${app.packageName}`.toLowerCase().includes(query.toLowerCase())).map((app) => <button type="button" role="option" aria-selected={identifier === app.packageName} key={app.packageName} onClick={() => { onSelect(app.packageName, app.name); setOpen(false); }} className="block w-full rounded-sm px-1.5 py-1 text-left leading-tight hover:bg-brand/10 focus-visible:outline-1 focus-visible:outline-brand">
          <span className="block truncate text-fg">{app.name || app.packageName}</span>{app.name && <span className="block truncate text-[10px] text-faint">{app.packageName}</span>}
        </button>)}
      </div>
    </div>}
  </div>;
}
