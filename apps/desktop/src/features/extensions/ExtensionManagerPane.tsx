import { useState, type ReactNode } from 'react';
import { Package, Settings, RefreshCw, Plus, Search } from 'lucide-react';
import { PanelShell, GhostButton, IconGhostButton } from '@/layout/shell/PanelShell';
import { useExtensionWorkbench } from './extension-workbench.store';
import { useExtensionManagement } from './use-extension-manager';
import { ExtensionDropZone } from './ExtensionDropZone';
import { Input } from '@/ui/controls';
import { isNewerExtensionVersion } from './extension-version';

const buttonClass = 'h-6 rounded-sm px-1.5 text-badge text-dim enabled:hover:bg-raised disabled:opacity-40';
export function ExtensionManagerPane(): ReactNode {
  const manager = useExtensionManagement();
  const [query, setQuery] = useState('');
  const [dropError, setDropError] = useState('');
  const filtered = manager.extensions.filter(item => `${item.name} ${item.id}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const installed = new Set(manager.extensions.map(item => item.id));
  const supported = (platforms: string[]): boolean => !manager.platform || platforms.includes(manager.platform);
  const compatible = manager.registry.filter(item => supported(item.platforms));
  const available = compatible.filter(item => !installed.has(item.id) && `${item.name} ${item.id}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const registryById = new Map(compatible.map(item => [item.id, item]));
  return <ExtensionDropZone onZip={(path) => { setDropError(''); manager.setPending(path); }} onReject={setDropError}>
    <PanelShell title="扩展" actions={<>
      <GhostButton disabled={manager.busy || (manager.manual && !manager.source.trim())} onClick={() => { setDropError(''); void manager.choose(); }}><Plus size={12} />安装 ZIP…</GhostButton>
      <IconGhostButton label="刷新扩展" title="刷新" disabled={manager.busy} onClick={() => { void manager.refresh(); void manager.refreshRegistry(); }}><RefreshCw size={12} /></IconGhostButton>
    </>}>
    <div className="flex h-full min-h-0 flex-col text-badge" data-testid="extension-manager">
      <div className="shrink-0 border-b border-line p-2">
        <label className="flex h-6 items-center gap-1 border border-line bg-canvas px-1.5 text-faint"><Search size={12} /><Input aria-label="搜索扩展" placeholder="搜索扩展" value={query} onChange={event => setQuery(event.target.value)} className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-fg outline-none" /></label>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {manager.manual ? <div className="p-2"><Input aria-label="扩展 ZIP 路径" value={manager.source} onChange={event => manager.setSource(event.target.value)} className="w-full" /></div> : null}
        {manager.pending ? <div className="space-y-1 border-b border-line p-2"><div className="text-pending">扩展可运行本地代码，仅安装可信来源</div><div className="break-all text-faint">{manager.pending}</div><div className="flex gap-1"><button type="button" disabled={manager.busy} onClick={() => void manager.install()} className={buttonClass}>确认安装</button><button type="button" disabled={manager.busy} onClick={() => manager.setPending(null)} className={buttonClass}>取消安装</button></div></div> : null}
        {manager.status ? <div role="status" className="px-2 py-1 text-dim">{manager.status}</div> : null}
        {manager.error ? <div role="alert" className="break-words px-2 py-1 text-failed">{manager.error}</div> : null}
        {dropError ? <div role="alert" className="break-words px-2 py-1 text-failed">{dropError}</div> : null}
        <details open className="group">
          <summary className="cursor-pointer border-b border-line px-2 py-1 text-dim">扩展仓库 <span className="text-faint">{manager.registryLoading ? '…' : compatible.length}</span></summary>
          {manager.registryError ? <div className="px-2 py-1 text-faint">{manager.registryError}</div> : null}
          {available.length ? <ul aria-label="扩展仓库" className="divide-y divide-line">{available.map(item => <li key={item.id} className="p-2">
            <div className="flex items-start gap-2"><Package size={24} strokeWidth={1.25} className="mt-0.5 shrink-0 text-faint" />
              <div className="min-w-0 flex-1"><div className="flex items-baseline gap-1"><span className="truncate font-medium text-fg">{item.name}</span><span className="shrink-0 text-faint">{item.version}</span></div><div className="truncate text-faint" title={item.id}>{item.description ?? item.id}</div></div>
              <button type="button" disabled={manager.busy} onClick={() => void manager.installFromRegistry(item.id)} className={buttonClass}>安装</button>
            </div>
          </li>)}</ul> : null}
          {!manager.registryLoading && manager.registry.length > 0 && available.length === 0 ? <div className="px-2 py-1 text-faint">仓库中的扩展已安装，可在下方检查更新</div> : null}
        </details>
        <details open className="group">
          <summary className="cursor-pointer border-b border-line px-2 py-1 text-dim">已安装 <span className="text-faint">{manager.extensions.length}</span></summary>
          {filtered.length ? <ul aria-label="已安装扩展" className="divide-y divide-line">{filtered.map(item => <li key={item.id} className="p-2">
            <div className="flex items-start gap-2">
              <Package size={24} strokeWidth={1.25} className="mt-0.5 shrink-0 text-faint" />
              <div className="min-w-0 flex-1"><div className="flex items-baseline gap-1"><span className="truncate font-medium text-fg">{item.name}</span><span className="shrink-0 text-faint">{item.version}</span>{isNewerExtensionVersion(registryById.get(item.id)?.version ?? '', item.version) ? <span className="text-brand">可更新 {registryById.get(item.id)!.version}</span> : null}</div><div className="truncate text-faint" title={item.id}>{item.id}</div><span className="text-dim">{item.enabled ? '已启用' : '已禁用'}</span></div>
              {isNewerExtensionVersion(registryById.get(item.id)?.version ?? '', item.version) ? <button type="button" disabled={manager.busy} onClick={() => void manager.installFromRegistry(item.id)} className={buttonClass}>更新</button> : null}
              <details className="relative shrink-0"><summary aria-label={`管理 ${item.name}`} className="flex size-[22px] cursor-pointer list-none items-center justify-center rounded-sm text-dim hover:bg-raised"><Settings size={12} /></summary><div className="absolute right-0 top-full z-20 min-w-20 border border-line bg-panel p-1"><button type="button" disabled={manager.busy} onClick={() => void manager.mutate(item, false)} className={`${buttonClass} block w-full text-left`}>{item.enabled ? '禁用' : '启用'}</button>{item.previousVersion ? <button type="button" disabled={manager.busy} onClick={() => void manager.rollback(item)} className={`${buttonClass} block w-full text-left`}>回滚到 {item.previousVersion}</button> : null}<button type="button" disabled={manager.busy} onClick={() => manager.setRemoveId(item.id)} className={`${buttonClass} block w-full text-left`}>卸载</button></div></details>
            </div>
            {item.panels.length ? <div className="mt-1 flex flex-wrap gap-1 pl-8">{item.panels.map(panel => <button type="button" key={panel.id} disabled={manager.busy || !item.enabled} onClick={() => useExtensionWorkbench.getState().open(item.id, panel)} className={buttonClass}>打开 {panel.title}</button>)}</div> : null}
            {manager.removeId === item.id ? <div className="mt-1 flex flex-wrap items-center gap-1"><span className="text-pending">卸载 {item.name}？</span><button type="button" disabled={manager.busy} onClick={() => void manager.mutate(item, true)} className={buttonClass}>确认卸载</button><button type="button" disabled={manager.busy} onClick={() => manager.setRemoveId(null)} className={buttonClass}>取消</button></div> : null}
          </li>)}</ul> : null}
        </details>
      </div>
    </div>
    </PanelShell>
  </ExtensionDropZone>;
}
