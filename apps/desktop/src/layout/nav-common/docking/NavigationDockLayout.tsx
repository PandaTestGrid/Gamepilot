import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { DockviewReact, type DockviewApi, type DockviewReadyEvent, type IDockviewPanelProps, type IDockviewPanelHeaderProps, type IDockviewHeaderActionsProps } from 'dockview-react';
import type { SerializedDockview } from 'dockview-react';
import { restoreDockLayout, readDockLayout, DOCKVIEW_STORAGE_SUFFIX, addDockPanel } from './dockview-layout';
import { edgeOnlyResolver, guardSimpleDrop, isSimpleDockLayout } from './simple-dock';
import 'dockview-react/dist/styles/dockview.css';
import './navigation-dock.css';

export interface NavigationDockPanel { id: string; title: string; content: ReactNode; headerActions?: ReactNode }
const HeaderActionsContext = createContext<readonly NavigationDockPanel[]>([]);
function PanelHeaderActions({ activePanel }: IDockviewHeaderActionsProps): ReactNode {
  const panels = useContext(HeaderActionsContext);
  return panels.find(panel => panel.id === activePanel?.id)?.headerActions ?? null;
}
export interface NavigationDockLayoutProps {
  panels: readonly NavigationDockPanel[];
  /** Temporary single-panel layout; never overwrites the saved layout. */
  focusPanel?: string;
  /** Optional opt-in localStorage key. Layouts never contain panel content. */
  storageKey?: string;
  className?: string;
}

/** Dockview owns slots; React owns one permanent portal destination per functional panel. */
class PanelHosts {
  parking: HTMLDivElement | null = null;
  setParking(element: HTMLDivElement | null): void { this.parking = element; }
  hosts = new Map<string, HTMLDivElement>();
  slots = new Map<string, HTMLDivElement>();
  place(id: string): void {
    const host = this.hosts.get(id);
    const slot = this.slots.get(id);
    if (!host) return;
    host.toggleAttribute('hidden', !slot);
    host.toggleAttribute('inert', !slot);
    const destination = slot ?? this.parking;
    if (destination && host.parentElement !== destination) destination.appendChild(host);
  }
  parkAll(): void {
    this.hosts.forEach(host => {
      host.setAttribute('hidden', '');
      host.setAttribute('inert', '');
      this.parking?.appendChild(host);
    });
  }
}
const HostsContext = createContext<PanelHosts | null>(null);

function PanelSlot({ api }: IDockviewPanelProps): ReactNode {
  const hosts = useContext(HostsContext)!;
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = slot.current!;
    const sync = (): void => {
      if (api.isVisible) hosts.slots.set(api.id, element);
      else if (hosts.slots.get(api.id) === element) hosts.slots.delete(api.id);
      hosts.place(api.id);
    };
    sync();
    const visibility = api.onDidVisibilityChange(sync);
    return () => {
      visibility.dispose();
      if (hosts.slots.get(api.id) === element) hosts.slots.delete(api.id);
      hosts.place(api.id);
    };
  }, [api, hosts]);
  return <div ref={slot} className="navigation-dock-slot" />;
}

function StablePanel({ panel, hosts }: { panel: NavigationDockPanel; hosts: PanelHosts }): ReactNode {
  const [host] = useState(() => {
    const element = document.createElement('div');
    element.className = 'navigation-dock-host';
    element.dataset.dockPanel = panel.id;
    return element;
  });
  useLayoutEffect(() => {
    hosts.hosts.set(panel.id, host);
    hosts.place(panel.id);
    return () => { hosts.hosts.delete(panel.id); host.remove(); };
  }, [host, hosts, panel.id]);
  return createPortal(panel.content, host, panel.id);
}

// Core supplies tab selection and focus around this title-only renderer.
// No default tab close (including middle-click), popout action or destructive context menu.
function PanelTab({ api }: IDockviewPanelHeaderProps): ReactNode {
  const [title, setTitle] = useState(api.title);
  useEffect(() => {
    const subscription = api.onDidTitleChange(event => setTitle(event.title));
    return () => subscription.dispose();
  }, [api]);
  return <span className="navigation-dock-title" title={title}>{title}</span>;
}
const components = { navigation: PanelSlot };
const noContextMenu = () => [];

export function NavigationDockLayout({ panels, focusPanel, storageKey, className = '' }: NavigationDockLayoutProps): ReactNode {
  const [hosts] = useState(() => new PanelHosts());
  const [api, setApi] = useState<DockviewApi | null>(null);
  const state = useRef<{ focus?: string; key?: string; ids: string; saved?: SerializedDockview } | null>(null);
  const persist = (): void => {
    const current = state.current;
    if (!api || !current || current.focus) return;
    const layout = api.toJSON();
    if (!isSimpleDockLayout(layout, current.ids.split(','))) return;
    current.saved = layout;
    try { if (current.key) localStorage.setItem(current.key + DOCKVIEW_STORAGE_SUFFIX, JSON.stringify(layout)); } catch { /* Storage is optional. */ }
  };

  // onReady is the only entry point that creates the initial grid, never a props renderer.
  const onReady = ({ api: readyApi }: DockviewReadyEvent): void => { setApi(readyApi); };
  useLayoutEffect(() => {
    if (!api) return;
    const previous = state.current;
    const focused = focusPanel && panels.some(panel => panel.id === focusPanel) ? focusPanel : undefined;
    const visible = focused ? panels.filter(panel => panel.id === focused) : panels;
    const ids = visible.map(panel => panel.id).join(',');
    if (!previous || previous.key !== storageKey || previous.focus !== focused || previous.ids !== ids) {
      persist();
      const saved = previous && previous.key === storageKey ? previous.saved : readDockLayout(storageKey);
      state.current = null;
      hosts.parkAll();
      restoreDockLayout(api, visible, focused ? undefined : saved);
      state.current = { focus: focused, key: storageKey, ids, saved };
    }
    hosts.hosts.forEach((_, id) => hosts.place(id));
    visible.forEach(panel => {
      addDockPanel(api, panel);
      const existing = api.getPanel(panel.id)!;
      if (existing.api.title !== panel.title) existing.api.setTitle(panel.title);
    });
    persist();
  });

  useEffect(() => {
    if (!api) return;
    const layout = api.onDidLayoutChange(persist);
    const drop = api.onWillDrop(event => guardSimpleDrop(api, event));
    const overlay = api.onWillShowOverlay(event => guardSimpleDrop(api, event));
    return () => { layout.dispose(); drop.dispose(); overlay.dispose(); };
  });

  return <HostsContext.Provider value={hosts}><HeaderActionsContext.Provider value={panels}>
    <div className={`navigation-dock-layout ${className}`}>
      <DockviewReact className="navigation-dock-view" components={components} onReady={onReady}
        defaultRenderer="onlyWhenVisible" defaultTabComponent={PanelTab} rightHeaderActionsComponent={PanelHeaderActions}
        dndStrategy="pointer" dropPositionResolver={edgeOnlyResolver}
        getTabContextMenuItems={noContextMenu} getTabGroupChipContextMenuItems={noContextMenu}
        disableFloatingGroups />
      <div hidden ref={element => hosts.setParking(element)} />
      {panels.map(panel => <StablePanel key={panel.id} panel={panel} hosts={hosts} />)}
    </div>
  </HeaderActionsContext.Provider></HostsContext.Provider>;
}
