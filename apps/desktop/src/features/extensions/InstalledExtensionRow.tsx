import { useState } from 'react';
import { ExtensionGlyph } from './ExtensionGlyph';
import { ExtensionRowMenu, type ExtensionMenuItem } from './ExtensionRowMenu';
import { isNewerExtensionVersion } from './extension-version';
import type { ExtensionInfo, ExtensionView } from '@/lib/rpc/extensions';

export function InstalledExtensionRow({
  item,
  updateVersion,
  busy,
  removeId,
  onSetRemoveId,
  onInstallUpdate,
  onMutate,
  onRollback,
  onRunCommand,
  onOpenView,
}: {
  item: ExtensionInfo;
  updateVersion?: string;
  busy: boolean;
  removeId: string | null;
  onSetRemoveId: (id: string | null) => void;
  onInstallUpdate: (id: string) => void;
  onMutate: (item: ExtensionInfo, remove: boolean) => void;
  onRollback: (item: ExtensionInfo) => void;
  onRunCommand: (item: ExtensionInfo, command: string) => void;
  onOpenView: (item: ExtensionInfo, view: ExtensionView) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const hasUpdate = isNewerExtensionVersion(updateVersion ?? '', item.version);
  const menuItems: ExtensionMenuItem[] = [
    {
      label: item.enabled ? '禁用' : '启用',
      disabled: busy,
      onSelect: () => onMutate(item, false),
    },
  ];
  for (const command of item.commands) {
    menuItems.push({
      label: command.title,
      disabled: busy,
      onSelect: () => onRunCommand(item, command.id),
    });
  }
  if (item.previousVersion) {
    menuItems.push({
      label: `回滚到 ${item.previousVersion}`,
      disabled: busy,
      onSelect: () => onRollback(item),
    });
  }
  menuItems.push({
    label: '卸载',
    danger: true,
    disabled: busy,
    onSelect: () => onSetRemoveId(item.id),
  });
  const openDefaultView = (): void => {
    const view = item.views[0];
    if (item.enabled && view) onOpenView(item, view);
  };

  return (
    <li
      className="extm-row extm-row-clickable"
      tabIndex={0}
      onClick={(event) => {
        if ((event.target as HTMLElement).closest('button')) return;
        openDefaultView();
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openDefaultView();
        }
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuOpen(true);
      }}
    >
      <ExtensionGlyph id={item.id} name={item.name} />
      <div className="extm-row-main">
        <div className="extm-row-head">
          <span className="extm-row-name" title={item.name}>
            {item.name}
          </span>
          <span className="extm-row-version">{item.version}</span>
          {!item.enabled ? <span className="extm-status is-off">已禁用</span> : null}
        </div>
        {item.description ? (
          <div className="extm-row-description" title={item.description}>
            {item.description}
          </div>
        ) : null}
        <div className="extm-row-publisher" title={item.id}>
          {item.publisher ?? item.id}
        </div>
        {item.runtime.status === 'error' ? (
          <div className="extm-row-error">{item.runtime.error ?? '运行错误'}</div>
        ) : null}
        <div className="extm-row-actions">
          {hasUpdate ? (
            <button
              type="button"
              className="extm-btn extm-btn-primary"
              disabled={busy}
              onClick={() => onInstallUpdate(item.id)}
            >
              更新
            </button>
          ) : null}
        </div>
        {removeId === item.id ? (
          <div className="extm-confirm">
            <span>卸载 {item.name}？</span>
            <button
              type="button"
              className="extm-btn extm-btn-secondary"
              disabled={busy}
              onClick={() => onMutate(item, true)}
            >
              确认卸载
            </button>
            <button
              type="button"
              className="extm-btn extm-btn-secondary"
              disabled={busy}
              onClick={() => onSetRemoveId(null)}
            >
              取消
            </button>
          </div>
        ) : null}
      </div>
      <ExtensionRowMenu
        name={item.name}
        items={menuItems}
        open={menuOpen}
        onOpenChange={setMenuOpen}
      />
    </li>
  );
}
