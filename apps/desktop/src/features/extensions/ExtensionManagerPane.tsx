import { useState, type ReactNode } from 'react';
import { ChevronRight, Plus, RefreshCw, Search, X } from 'lucide-react';
import { PanelShell, GhostButton, IconGhostButton } from '@/layout/shell/PanelShell';
import { useExtensionWorkbench } from './extension-workbench.store';
import { useExtensionManagement } from './use-extension-manager';
import { ExtensionDropZone } from './ExtensionDropZone';
import { InstalledExtensionRow } from './InstalledExtensionRow';
import { MarketplaceExtensionRow } from './MarketplaceExtensionRow';
import { runExtensionCommand, type ExtensionInfo } from '@/lib/rpc/extensions';
import { messageOf } from '@/lib/errors';
import './extension-manager.css';

export function ExtensionManagerPane(): ReactNode {
  const manager = useExtensionManagement();
  const [query, setQuery] = useState('');
  const [dropError, setDropError] = useState('');
  const [commandStatus, setCommandStatus] = useState('');
  const term = query.trim().toLocaleLowerCase();
  const matches = (...fields: (string | undefined)[]): boolean =>
    !term || fields.some((field) => (field ?? '').toLocaleLowerCase().includes(term));
  const filtered = manager.extensions.filter((item) =>
    matches(item.name, item.id, item.publisher, item.description),
  );
  const installed = new Set(manager.extensions.map((item) => item.id));
  const supported = (platforms: string[]): boolean => !manager.platform || platforms.includes(manager.platform);
  const compatible = manager.registry.filter((item) => supported(item.platforms));
  const available = compatible.filter(
    (item) => !installed.has(item.id) && matches(item.name, item.id, item.publisher, item.description),
  );
  const registryById = new Map(compatible.map((item) => [item.id, item]));
  const showMarketplace = manager.registryLoading || Boolean(manager.registryError) || available.length > 0;
  const showInstalled = filtered.length > 0;
  const runCommand = async (item: ExtensionInfo, command: string): Promise<void> => {
    setCommandStatus('');
    try {
      const result = await runExtensionCommand(item.id, command);
      setCommandStatus(
        result.result === undefined || result.result === null
          ? '已执行'
          : `已执行：${JSON.stringify(result.result).slice(0, 300)}`,
      );
    } catch (cause) {
      setCommandStatus(messageOf(cause));
    }
  };
  return (
    <ExtensionDropZone
      onZip={(path) => {
        setDropError('');
        manager.setPending(path);
      }}
      onReject={setDropError}
    >
      <PanelShell
        title="扩展: 商店"
        actions={
          <>
            <GhostButton
              disabled={manager.busy || (manager.manual && !manager.source.trim())}
              onClick={() => {
                setDropError('');
                void manager.choose();
              }}
            >
              <Plus size={12} />
              安装 ZIP…
            </GhostButton>
            <IconGhostButton
              label="刷新扩展"
              title="刷新"
              disabled={manager.busy}
              onClick={() => {
                void manager.refresh();
                void manager.refreshRegistry();
              }}
            >
              <RefreshCw size={12} />
            </IconGhostButton>
          </>
        }
      >
        <div className="extm-root" data-testid="extension-manager">
          <div className="extm-search-wrap">
            <div className="extm-search">
              <Search size={13} strokeWidth={1.8} />
              <input
                aria-label="搜索扩展"
                placeholder="搜索扩展"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              {query ? (
                <button
                  type="button"
                  className="extm-search-clear"
                  aria-label="清除搜索"
                  title="清除"
                  onClick={() => setQuery('')}
                >
                  <X size={12} />
                </button>
              ) : null}
            </div>
          </div>
          <div className="extm-scroll">
            {manager.manual ? (
              <div className="extm-manual-path">
                <input
                  aria-label="扩展 ZIP 路径"
                  value={manager.source}
                  onChange={(event) => manager.setSource(event.target.value)}
                />
              </div>
            ) : null}
            {manager.pending ? (
              <div className="extm-notice is-warning">
                <div>扩展可运行本地代码，仅安装可信来源</div>
                <div className="break-all">{manager.pending}</div>
                <div className="extm-notice-actions">
                  <button
                    type="button"
                    disabled={manager.busy}
                    onClick={() => void manager.install()}
                    className="extm-btn extm-btn-secondary"
                  >
                    确认安装
                  </button>
                  <button
                    type="button"
                    disabled={manager.busy}
                    onClick={() => manager.setPending(null)}
                    className="extm-btn extm-btn-secondary"
                  >
                    取消安装
                  </button>
                </div>
              </div>
            ) : null}
            {manager.status ? (
              <div role="status" className="extm-notice">
                {manager.status}
              </div>
            ) : null}
            {manager.error ? (
              <div role="alert" className="extm-notice is-error">
                {manager.error}
              </div>
            ) : null}
            {dropError ? (
              <div role="alert" className="extm-notice is-error">
                {dropError}
              </div>
            ) : null}
            {commandStatus ? (
              <div role="status" className="extm-notice">
                {commandStatus}
              </div>
            ) : null}
            {showMarketplace ? (
              <details open className="extm-section">
                <summary>
                  <ChevronRight size={12} className="extm-section-chevron" />
                  扩展仓库
                  <span className="extm-section-count">
                    {manager.registryLoading ? '…' : available.length}
                  </span>
                </summary>
                {manager.registryError ? <div className="extm-notice">{manager.registryError}</div> : null}
                {available.length ? (
                  <ul aria-label="扩展仓库" className="extm-list">
                    {available.map((item) => (
                      <MarketplaceExtensionRow
                        key={item.id}
                        item={item}
                        busy={manager.busy}
                        onInstall={() => void manager.installFromRegistry(item.id)}
                      />
                    ))}
                  </ul>
                ) : null}
              </details>
            ) : null}
            {showInstalled ? (
              <details open className="extm-section">
                <summary>
                  <ChevronRight size={12} className="extm-section-chevron" />
                  已安装
                  <span className="extm-section-count">{filtered.length}</span>
                </summary>
                <ul aria-label="已安装扩展" className="extm-list">
                  {filtered.map((item) => (
                    <InstalledExtensionRow
                      key={item.id}
                      item={item}
                      updateVersion={registryById.get(item.id)?.version}
                      busy={manager.busy}
                      removeId={manager.removeId}
                      onSetRemoveId={manager.setRemoveId}
                      onInstallUpdate={(id) => void manager.installFromRegistry(id)}
                      onMutate={(extension, remove) => void manager.mutate(extension, remove)}
                      onRollback={(extension) => void manager.rollback(extension)}
                      onRunCommand={(extension, command) => void runCommand(extension, command)}
                      onOpenView={(extension, view) =>
                        useExtensionWorkbench.getState().open(extension.id, view)
                      }
                    />
                  ))}
                </ul>
              </details>
            ) : null}
            {term && !showMarketplace && !showInstalled ? (
              <div className="extm-empty">未找到扩展</div>
            ) : null}
          </div>
        </div>
      </PanelShell>
    </ExtensionDropZone>
  );
}
