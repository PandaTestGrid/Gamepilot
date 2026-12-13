import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { DockviewReact, type DockviewApi, type IDockviewPanelHeaderProps, type IDockviewHeaderActionsProps } from 'dockview-react';
import { addWorkspacePanel, defaultWorkspaceLayout, readWorkspaceLayout, sanitizeWorkspaceLayout } from './workspace-layout';
import { WorkspacePanelHosts, WorkspaceHostsContext } from './workspace-panel-hosts';
import { WorkspacePanelSlot, StableWorkspacePanel } from './panel-hosts';
import 'dockview-react/dist/styles/dockview.css';
import './workspace-dock.css';
import { DockPanelCollapseButton } from './DockPanelCollapseButton';

export interface DockWorkspacePanel { id: string; title: string; content: ReactNode; headerActions?: ReactNode; closable?: boolean; collapsible?: boolean; initialWidth?: number; minWidth?: number; location?: 'left' | 'right' | 'center' | 'bottom' }
export interface DockWorkspaceProps {
  panels: readonly DockWorkspacePanel[];
  visibleIds: readonly string[];
  storageKey: string;
  defaultLayout?: (api: DockviewApi, panels: readonly DockWorkspacePanel[]) => void;
  onPanelClose?: (id: string) => void;
  onReady?: (api: DockviewApi) => void;
  resetKey?: string | number;
  className?: string;
}
const HeaderContext = createContext<{ panels: readonly DockWorkspacePanel[]; close?: (id: string) => void }>({ panels: [] });
function WorkspaceHeaderActions({ activePanel }: IDockviewHeaderActionsProps): ReactNode {
  const { panels } = useContext(HeaderContext);
  return panels.find(panel => panel.id === activePanel?.id)?.headerActions ?? null;
}
function WorkspaceTab({ api }: IDockviewPanelHeaderProps): ReactNode {
  const { panels, close } = useContext(HeaderContext);
  const panel = panels.find(item => item.id === api.id);
  const hosts = useContext(WorkspaceHostsContext)!;
  const slot = useRef<HTMLDivElement>(null);
  const [hasHeader, setHasHeader] = useState(false);
  useLayoutEffect(() => {
    const element = slot.current!;
    const update = (): void => setHasHeader(!!element.querySelector('.workspace-dock-header-host:not(:empty)'));
    const observer = new MutationObserver(update);
    observer.observe(element, { subtree: true, childList: true });
    hosts.headerSlots.set(api.id, element); hosts.placeHeader(api.id);
    update();
    return () => { observer.disconnect(); if (hosts.headerSlots.get(api.id) === element) hosts.headerSlots.delete(api.id); hosts.placeHeader(api.id); };
  }, [hosts, api]);
  return <div className="workspace-dock-tab" onPointerDown={event => {
    const interactive = event.target instanceof Element ? event.target.closest('button,input,select,textarea,a,[role="button"],[role="tab"],[contenteditable="true"]') : null;
    if (interactive && event.currentTarget.contains(interactive)) event.stopPropagation();
  }}>
    <div ref={slot} className="workspace-dock-header-outlet" />
    {!hasHeader ? <div className="workspace-dock-fallback flex min-h-7 items-center border-b border-line px-2">
      <span className="px-2 text-panelhead font-medium">{panel?.title ?? api.title}</span>
      <div className="min-w-2 flex-1" />
      {panel?.collapsible ? <DockPanelCollapseButton api={api} title={panel.title} /> : panel?.closable !== false && close ? <button type="button" aria-label={`关闭 ${panel?.title ?? api.title}`} onClick={event => { event.stopPropagation(); close(api.id); }}>×</button> : null}
    </div> : null}
  </div>;
}
const components = { workspace: WorkspacePanelSlot };
const noContextMenu = () => [];
export function DockWorkspace(props: DockWorkspaceProps): ReactNode {
  const { panels, visibleIds, storageKey, resetKey, className = '' } = props;
  const latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; });
  const [hosts] = useState(() => new WorkspacePanelHosts());
  const [api, setApi] = useState<DockviewApi | null>(null);
  const state = useRef<{ key: string; resetKey?: string | number; changing: boolean } | null>(null);
  const locations = useRef(new Map<string, DockWorkspacePanel['location']>());
  const syncLocations = (): void => {
    if (!api) return;
    const current = latest.current;
    for (const panel of current.panels) {
      if (!panel.location || !current.visibleIds.includes(panel.id)) continue;
      const previous = locations.current.get(panel.id);
      locations.current.set(panel.id, panel.location);
      if (previous === panel.location) continue;
      const target = api.getPanel(panel.id);
      const group = api.getPanel('editor')?.group ?? api.activeGroup;
      if (target && group) {
        target.api.moveTo({ group, position: panel.location });
        if (panel.initialWidth && (panel.location === 'left' || panel.location === 'right')) target.api.setSize({ width: panel.initialWidth });
      }
    }
  };
  const applyConstraints = (): void => {
    if (!api) return;
    for (const panel of latest.current.panels) {
      if (!panel.minWidth || !latest.current.visibleIds.includes(panel.id)) continue;
      api.getPanel(panel.id)?.group.api.setConstraints({ minimumWidth: panel.minWidth });
    }
  };
  const persist = (): void => {
    if (!api || !state.current || state.current.changing) return;
    const layout = sanitizeWorkspaceLayout(api.toJSON(), latest.current.panels);
    try { if (layout) localStorage.setItem(state.current.key, JSON.stringify(layout)); } catch { /* Optional persistence. */ }
  };
  const rebuild = (restore: boolean): void => {
    if (!api) return;
    const current = latest.current;
    const visible = current.panels.filter(panel => current.visibleIds.includes(panel.id));
    state.current = { key: current.storageKey, resetKey: current.resetKey, changing: true };
    hosts.parkAll();
    const saved = restore ? readWorkspaceLayout(current.storageKey, visible) : null;
    let restored = false;
    if (saved) { try { api.fromJSON(saved); restored = true; } catch { /* Invalid library payload falls back. */ } }
    if (!restored) (current.defaultLayout ?? defaultWorkspaceLayout)(api, visible);
    for (const panel of visible) addWorkspacePanel(api, panel);
    if (restored) for (const panel of visible) if (panel.location) locations.current.set(panel.id, panel.location);
    syncLocations();
    applyConstraints();
    state.current.changing = false;
    hosts.hosts.forEach((_, id) => hosts.place(id)); persist();
  };
  useLayoutEffect(() => {
    if (!api) return;
    if (!state.current || state.current.key !== storageKey || state.current.resetKey !== resetKey) rebuild(!state.current || state.current.key !== storageKey);
    else {
      state.current.changing = true;
      for (const panel of [...api.panels]) if (!visibleIds.includes(panel.id) || !panels.some(item => item.id === panel.id)) { locations.current.delete(panel.id); api.removePanel(panel); }
      for (const panel of panels.filter(item => visibleIds.includes(item.id))) {
        addWorkspacePanel(api, panel);
        const existing = api.getPanel(panel.id)!;
        if (existing.api.title !== panel.title) existing.api.setTitle(panel.title);
      }
      syncLocations();
      applyConstraints();
      state.current.changing = false;
      hosts.hosts.forEach((_, id) => hosts.place(id)); persist();
    }
  });
  useEffect(() => {
    if (!api) return;
    const changed = api.onDidLayoutChange(persist);
    const reset = (): void => rebuild(false);
    const restore = (event: Event): void => {
      const current = latest.current;
      const visible = current.panels.filter(panel => current.visibleIds.includes(panel.id));
      const saved = sanitizeWorkspaceLayout((event as CustomEvent<unknown>).detail, visible);
      if (!saved) return;
      state.current = { key: current.storageKey, resetKey: current.resetKey, changing: true };
      hosts.parkAll();
      try { api.fromJSON(saved); for (const panel of visible) addWorkspacePanel(api, panel); }
      catch { (current.defaultLayout ?? defaultWorkspaceLayout)(api, visible); }
      syncLocations();
      applyConstraints();
      state.current.changing = false;
      hosts.hosts.forEach((_, id) => hosts.place(id)); persist();
    };
    window.addEventListener('gamepilot:reset-home-layout', reset);
    window.addEventListener('gamepilot:restore-home-layout', restore);
    return () => { changed.dispose(); window.removeEventListener('gamepilot:reset-home-layout', reset); window.removeEventListener('gamepilot:restore-home-layout', restore); };
  });
  return <WorkspaceHostsContext.Provider value={hosts}><HeaderContext.Provider value={{ panels, close: props.onPanelClose }}>
    <div className={`workspace-dock-layout ${className}`}>
      <DockviewReact className="workspace-dock-view" components={components} onReady={({ api }) => { setApi(api); latest.current.onReady?.(api); }}
        defaultRenderer="onlyWhenVisible" defaultTabComponent={WorkspaceTab} rightHeaderActionsComponent={WorkspaceHeaderActions}
        dndStrategy="pointer" getTabContextMenuItems={noContextMenu} getTabGroupChipContextMenuItems={noContextMenu} disableFloatingGroups />
      <div hidden ref={element => hosts.setParking(element)} />
      {panels.map(panel => <StableWorkspacePanel key={panel.id} id={panel.id} content={panel.content} hosts={hosts} />)}
    </div>
  </HeaderContext.Provider></WorkspaceHostsContext.Provider>;
}
