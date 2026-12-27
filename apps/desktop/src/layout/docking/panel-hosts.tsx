import { useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { DockPanelChromeContext } from './dock-panel-chrome-context';
import type { IDockviewPanelProps } from 'dockview-react';

import { type WorkspacePanelHosts, WorkspaceHostsContext } from './workspace-panel-hosts';
export function WorkspacePanelSlot({ api }: IDockviewPanelProps): ReactNode {
  const hosts = useContext(WorkspaceHostsContext)!;
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = slot.current!;
    const sync = (): void => {
      if (api.isVisible) hosts.slots.set(api.id, element);
      else if (hosts.slots.get(api.id) === element) hosts.slots.delete(api.id);
      hosts.place(api.id);
    };
    sync(); const visibility = api.onDidVisibilityChange(sync);
    return () => { visibility.dispose(); if (hosts.slots.get(api.id) === element) hosts.slots.delete(api.id); hosts.place(api.id); };
  }, [api, hosts]);
  return <div ref={slot} className="workspace-dock-slot" />;
}
export function StableWorkspacePanel({ id, content, hosts }: { id: string; content: ReactNode; hosts: WorkspacePanelHosts }): ReactNode {
  const [host] = useState(() => { const element = document.createElement('div'); element.className = 'workspace-dock-host'; element.dataset.workspaceDockPanel = id; return element; });
  const [headerHost] = useState(() => { const element = document.createElement('div'); element.className = 'workspace-dock-header-host'; element.dataset.workspaceDockHeader = id; return element; });
  useLayoutEffect(() => {
    hosts.hosts.set(id, host); hosts.place(id);
    hosts.headerHosts.set(id, headerHost); hosts.placeHeader(id);
    return () => { hosts.hosts.delete(id); hosts.headerHosts.delete(id); host.remove(); headerHost.remove(); };
  }, [id, host, headerHost, hosts]);
  return <DockPanelChromeContext.Provider value={{ docked: true, headerTarget: headerHost, panelId: id }}>{createPortal(content, host, id)}</DockPanelChromeContext.Provider>;
}
