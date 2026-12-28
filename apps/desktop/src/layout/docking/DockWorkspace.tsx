import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { DockviewReact, type DockviewApi, type IDockviewPanelHeaderProps, type IDockviewHeaderActionsProps } from 'dockview-react';
import { DockExpandContext, type DockExpandValue } from './dock-expand-context';
import { addWorkspacePanel, defaultWorkspaceLayout, readWorkspaceLayout, sanitizeWorkspaceLayout } from './workspace-layout';
import { findPanelPlacement, type PanelPlacement } from './panel-placement';
import { WorkspacePanelHosts, WorkspaceHostsContext } from './workspace-panel-hosts';
import { WorkspacePanelSlot, StableWorkspacePanel } from './panel-hosts';
import 'dockview-react/dist/styles/dockview.css';
import './workspace-dock.css';
import { DockPanelCollapseButton } from './DockPanelCollapseButton';
import { clampPinnedWidth, clearPinnedWidth, isSashAdjacentToGroup, PINNED_MAX_WIDTH, PINNED_MIN_WIDTH, readPinnedWidth, writePinnedWidth } from './pinned-panel-width';

export interface DockWorkspacePanel { id: string; title: string; content: ReactNode; headerActions?: ReactNode; closable?: boolean; collapsible?: boolean; initialWidth?: number; minWidth?: number; location?: 'left' | 'right' | 'center' | 'bottom'; /** 新显示时挂到该面板右侧并占有初始宽度。 */ attachTo?: string; attachDirection?: 'left' | 'right'; /** 隐藏后再显示时把宽度恢复为 initialWidth。 */ restoreWidth?: boolean; /** 其他面板显隐时保持当前宽度，不参与均分。 */ preserveWidth?: boolean; /** 受保护宽度（px）：只有拖动它自己的分隔条才改变；窗口缩放、其他面板显隐、其他分隔条拖动都不影响。 */ pinnedWidth?: number }
export interface DockWorkspaceProps {
  panels: readonly DockWorkspacePanel[];
  visibleIds: readonly string[];
  storageKey: string;
  defaultLayout?: (api: DockviewApi, panels: readonly DockWorkspacePanel[]) => void;
  onPanelClose?: (id: string) => void;
  onReady?: (api: DockviewApi) => void;
  /** Called after the layout has been restored/built and panels exist. */
  onLayoutApplied?: (api: DockviewApi) => void;
  resetKey?: string | number;
  className?: string;
}
interface SizeSnapshot {
  readonly id: string;
  readonly width?: number;
  readonly height?: number;
}
interface HiddenPanelMemory {
  readonly placement: PanelPlacement;
  /** preserveWidth 面板隐藏前，其它可见栏的尺寸；重新显示时一起还原，避免邻居被撑开。 */
  readonly peers?: readonly SizeSnapshot[];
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
  /** 被「展开」占满停靠区的面板 id（Dockview 的 maximized group） */
  const [expandedPanelId, setExpandedPanelId] = useState<string | null>(null);
  const state = useRef<{ key: string; resetKey?: string | number; changing: boolean } | null>(null);
  const locations = useRef(new Map<string, DockWorkspacePanel['location']>());
  /** 隐藏前的停靠位置，重新显示时用来回到原位（不是持久化布局）。 */
  const placements = useRef(new Map<string, HiddenPanelMemory>());
  const pinnedWidths = useRef(new Map<string, number>());
  const sashDrag = useRef<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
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
      if (!latest.current.visibleIds.includes(panel.id)) continue;
      const target = api.getPanel(panel.id);
      if (!target) continue;
      if (panel.pinnedWidth) {
        if (sashDrag.current === panel.id) continue;
        let width = pinnedWidths.current.get(panel.id);
        if (width === undefined) {
          width = readPinnedWidth(window.localStorage, latest.current.storageKey, panel.id, panel.pinnedWidth);
          pinnedWidths.current.set(panel.id, width);
        }
        target.group.api.setConstraints({ minimumWidth: width, maximumWidth: width });
        if (Math.abs(target.api.width - width) > 0.5) target.api.setSize({ width });
      } else if (panel.minWidth) {
        target.group.api.setConstraints({ minimumWidth: panel.minWidth });
      }
    }
  };
  const snapshotPinnedWidths = (): Array<{ id: string; width: number }> => {
    if (!api) return [];
    const current = latest.current;
    const snapshot: Array<{ id: string; width: number }> = [];
    for (const panel of current.panels) {
      if (!panel.preserveWidth || !current.visibleIds.includes(panel.id)) continue;
      const width = api.getPanel(panel.id)?.api.width;
      if (width) snapshot.push({ id: panel.id, width });
    }
    return snapshot;
  };
  const restorePinnedWidths = (snapshot: ReadonlyArray<{ id: string; width: number }>): void => {
    if (!api) return;
    for (const { id, width } of snapshot) {
      if (!latest.current.visibleIds.includes(id)) continue;
      const panel = api.getPanel(id);
      if (panel && Math.abs(panel.api.width - width) > 0.5) panel.api.setSize({ width });
    }
  };
  const persist = (): void => {
    if (!api || !state.current || state.current.changing) return;
    const layout = sanitizeWorkspaceLayout(api.toJSON(), latest.current.panels);
    try { if (layout) localStorage.setItem(state.current.key, JSON.stringify(layout)); } catch { /* Optional persistence. */ }
  };
  const applyInitialWidths = (ids: readonly string[]): void => {
    if (!api) return;
    for (const id of ids) {
      const panel = latest.current.panels.find(item => item.id === id);
      const target = api.getPanel(id);
      if (panel?.restoreWidth && panel.initialWidth && target) target.api.setSize({ width: panel.initialWidth });
    }
  };
  const applyPlacementSizes = (placed: ReadonlyArray<{ id: string; memory?: HiddenPanelMemory }>): void => {
    if (!api) return;
    for (const { id, memory } of placed) {
      const placement = memory?.placement;
      const size = placement?.size;
      const target = api.getPanel(id);
      if (!placement || !size || !target) continue;
      if (placement.direction === 'left' || placement.direction === 'right') {
        if (size.width) target.api.setSize({ width: size.width });
      } else if (placement.direction === 'above' || placement.direction === 'below') {
        if (size.height) target.api.setSize({ height: size.height });
      }
    }
  };
  const restorePeers = (placed: ReadonlyArray<{ id: string; memory?: HiddenPanelMemory }>): void => {
    if (!api) return;
    const current = latest.current;
    const added = new Set(placed.map(({ id }) => id));
    for (const { memory } of placed) {
      for (const peer of memory?.peers ?? []) {
        if (!current.visibleIds.includes(peer.id)) continue;
        const panel = current.panels.find(item => item.id === peer.id);
        const target = api.getPanel(peer.id);
        if (!panel || !target || panel.pinnedWidth) continue;
        // 同样按初始宽度恢复的面板不被隐藏前的尺寸盖掉。
        if (added.has(peer.id) && panel.restoreWidth) continue;
        if (peer.width) target.api.setSize({ width: peer.width });
        if (peer.height) target.api.setSize({ height: peer.height });
      }
    }
  };
  const rebuild = (restore: boolean): void => {
    if (!api) return;
    const current = latest.current;
    const visible = current.panels.filter(panel => current.visibleIds.includes(panel.id));
    pinnedWidths.current.clear();
    placements.current.clear();
    if (!restore) for (const panel of current.panels) if (panel.pinnedWidth) clearPinnedWidth(window.localStorage, current.storageKey, panel.id);
    state.current = { key: current.storageKey, resetKey: current.resetKey, changing: true };
    hosts.parkAll();
    const saved = restore ? readWorkspaceLayout(current.storageKey, visible) : null;
    let restored = false;
    if (saved) { try { api.fromJSON(saved); restored = true; } catch { /* Invalid library payload falls back. */ } }
    if (!restored) (current.defaultLayout ?? defaultWorkspaceLayout)(api, visible);
    const added: string[] = [];
    for (const panel of visible) {
      const existed = Boolean(api.getPanel(panel.id));
      addWorkspacePanel(api, panel);
      if (!existed) added.push(panel.id);
    }
    if (restored) for (const panel of visible) if (panel.location) locations.current.set(panel.id, panel.location);
    syncLocations();
    applyConstraints();
    applyInitialWidths(added);
    state.current.changing = false;
    hosts.hosts.forEach((_, id) => hosts.place(id)); persist();
    latest.current.onLayoutApplied?.(api);
  };
  useLayoutEffect(() => {
    if (!api) return;
    if (!state.current || state.current.key !== storageKey || state.current.resetKey !== resetKey) rebuild(!state.current || state.current.key !== storageKey);
    else {
      const pinned = snapshotPinnedWidths();
      state.current.changing = true;
      const hidden = [...api.panels].filter(panel => !visibleIds.includes(panel.id) && panels.some(item => item.id === panel.id));
      if (hidden.length > 0) {
        const layout = api.toJSON();
        const visible = new Set(visibleIds);
        for (const panel of hidden) {
          const placement = findPanelPlacement(layout, panel.id, visible, { width: panel.api.width, height: panel.api.height });
          if (!placement) {
            placements.current.delete(panel.id);
            continue;
          }
          const preserve = panels.find(item => item.id === panel.id)?.preserveWidth === true;
          const peers = preserve
            ? api.panels
                .filter(item => item.id !== panel.id && visible.has(item.id))
                .map(item => ({ id: item.id, width: item.api.width, height: item.api.height }))
            : undefined;
          placements.current.set(panel.id, { placement, ...(peers ? { peers } : {}) });
        }
      }
      for (const panel of [...api.panels]) if (!visibleIds.includes(panel.id) || !panels.some(item => item.id === panel.id)) { locations.current.delete(panel.id); api.removePanel(panel); }
      for (const id of [...placements.current.keys()]) if (!panels.some(item => item.id === id)) placements.current.delete(id);
      const added: Array<{ id: string; memory?: HiddenPanelMemory }> = [];
      for (const panel of panels.filter(item => visibleIds.includes(item.id))) {
        const existed = Boolean(api.getPanel(panel.id));
        const memory = existed ? undefined : placements.current.get(panel.id);
        addWorkspacePanel(api, panel, memory?.placement);
        if (!existed) {
          added.push({ id: panel.id, memory });
          placements.current.delete(panel.id);
        }
        const existing = api.getPanel(panel.id)!;
        if (existing.api.title !== panel.title) existing.api.setTitle(panel.title);
      }
      syncLocations();
      applyConstraints();
      restorePinnedWidths(pinned);
      applyPlacementSizes(added);
      restorePeers(added);
      // 声明了 restoreWidth 的面板（例如工作流栏）按初始宽度覆盖。
      applyInitialWidths(added.map(({ id }) => id));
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
      pinnedWidths.current.clear();
      placements.current.clear();
      state.current = { key: current.storageKey, resetKey: current.resetKey, changing: true };
      hosts.parkAll();
      const added: string[] = [];
      try {
        api.fromJSON(saved);
        for (const panel of visible) {
          if (!api.getPanel(panel.id)) added.push(panel.id);
          addWorkspacePanel(api, panel);
        }
      } catch {
        (current.defaultLayout ?? defaultWorkspaceLayout)(api, visible);
      }
      syncLocations();
      applyConstraints();
      applyInitialWidths(added);
      state.current.changing = false;
      setExpandedPanelId(null);
      hosts.hosts.forEach((_, id) => hosts.place(id)); persist();
    };
    window.addEventListener('gamepilot:reset-home-layout', reset);
    window.addEventListener('gamepilot:restore-home-layout', restore);
    return () => { changed.dispose(); window.removeEventListener('gamepilot:reset-home-layout', reset); window.removeEventListener('gamepilot:restore-home-layout', restore); };
  });
  useEffect(() => {
    if (!api) return;
    const sub = api.onDidMaximizedGroupChange((event) => {
      setExpandedPanelId(event.isMaximized ? (event.group.panels[0]?.id ?? null) : null);
    });
    return () => sub.dispose();
  }, [api]);
  const toggleExpand = useCallback((panelId: string): void => {
    if (!api) return;
    const panel = api.getPanel(panelId);
    if (!panel) return;
    if (panel.api.isMaximized()) panel.api.exitMaximized();
    else panel.api.maximize();
  }, [api]);
  const expandValue = useMemo<DockExpandValue>(
    () => ({ canExpand: true, expandedPanelId, toggleExpand }),
    [expandedPanelId, toggleExpand],
  );
  const handlePointerDownCapture = (event: ReactPointerEvent<HTMLDivElement>): void => {    const currentApi = api;
    const root = rootRef.current;
    if (!currentApi || !root || event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    const sash = target?.closest('.dv-sash');
    if (!sash) return;
    const sashRect = sash.getBoundingClientRect();
    const current = latest.current;
    for (const panel of current.panels) {
      if (!panel.pinnedWidth || !current.visibleIds.includes(panel.id) || sashDrag.current === panel.id) continue;
      const group = root.querySelector(`[data-workspace-dock-panel="${panel.id}"]`)?.closest('.dv-groupview');
      const targetPanel = currentApi.getPanel(panel.id);
      if (!group || !targetPanel || !isSashAdjacentToGroup(sashRect, group.getBoundingClientRect())) continue;
      sashDrag.current = panel.id;
      // 拖动该面板自己的分隔条时临时放开宽度；松手后记住新宽度并重新锁住。
      targetPanel.group.api.setConstraints({ minimumWidth: PINNED_MIN_WIDTH, maximumWidth: Math.max(PINNED_MAX_WIDTH, currentApi.width) });
      const finish = (): void => {
        window.removeEventListener('pointerup', finish, true);
        window.removeEventListener('pointercancel', finish, true);
        window.removeEventListener('blur', finish);
        if (sashDrag.current !== panel.id) return;
        sashDrag.current = null;
        const live = currentApi.getPanel(panel.id);
        if (!live) return;
        const width = clampPinnedWidth(live.api.width);
        pinnedWidths.current.set(panel.id, width);
        writePinnedWidth(window.localStorage, latest.current.storageKey, panel.id, width);
        live.group.api.setConstraints({ minimumWidth: width, maximumWidth: width });
        if (Math.abs(live.api.width - width) > 0.5) live.api.setSize({ width });
        persist();
      };
      window.addEventListener('pointerup', finish, true);
      window.addEventListener('pointercancel', finish, true);
      window.addEventListener('blur', finish);
      break;
    }
  };
  return <WorkspaceHostsContext.Provider value={hosts}><DockExpandContext.Provider value={expandValue}><HeaderContext.Provider value={{ panels, close: props.onPanelClose }}>
    <div ref={rootRef} onPointerDownCapture={handlePointerDownCapture} className={`workspace-dock-layout ${className}`}>
      <DockviewReact className="workspace-dock-view" components={components} onReady={({ api }) => { setApi(api); latest.current.onReady?.(api); }}
        defaultRenderer="onlyWhenVisible" defaultTabComponent={WorkspaceTab} rightHeaderActionsComponent={WorkspaceHeaderActions}
        dndStrategy="pointer" getTabContextMenuItems={noContextMenu} getTabGroupChipContextMenuItems={noContextMenu} disableFloatingGroups />
      <div hidden ref={element => hosts.setParking(element)} />
      {panels.map(panel => <StableWorkspacePanel key={panel.id} id={panel.id} content={panel.content} hosts={hosts} />)}
    </div>
  </HeaderContext.Provider></DockExpandContext.Provider></WorkspaceHostsContext.Provider>;
}
