import type { DockviewApi, SerializedDockview } from 'dockview-react';
import type { PanelPlacement } from './panel-placement';
export const WORKSPACE_COMPONENT = 'workspace';
export interface DockPanelDescriptor { id: string; title: string; initialWidth?: number; attachTo?: string; attachDirection?: 'left' | 'right' }
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100000;

/** Copy only grid geometry and registered panel identities; never restore content, params or foreign components. */
export function sanitizeWorkspaceLayout(value: unknown, panels: readonly DockPanelDescriptor[]): SerializedDockview | null {
  if (!record(value) || !record(value.grid) || !record(value.panels)) return null;
  if (['floatingGroups', 'popoutGroups'].some(key => value[key] !== undefined && (!Array.isArray(value[key]) || value[key].length))) return null;
  if (value.edgeGroups !== undefined && (!record(value.edgeGroups) || Object.keys(value.edgeGroups).length)) return null;
  const grid = value.grid;
  if (!['HORIZONTAL', 'VERTICAL'].includes(String(grid.orientation)) || !finite(grid.width) || !finite(grid.height)) return null;
  const allowed = new Map(panels.map(panel => [panel.id, panel]));
  const seen = new Set<string>(), groups = new Set<string>(), retainedGroups = new Set<string>();
  const copiedPanels: Record<string, unknown> = {};
  let nodes = 0, invalid = false;
  const visit = (node: unknown, depth: number): Record<string, unknown> | null => {
    if (++nodes > 256 || depth > 16 || !record(node) || !finite(node.size)) { invalid = true; return null; }
    if (node.type === 'branch') {
      if (!Array.isArray(node.data) || node.data.length > 128) { invalid = true; return null; }
      const children = node.data.map(child => visit(child, depth + 1)).filter(Boolean);
      return children.length ? { type: 'branch', size: node.size, data: children } : null;
    }
    if (node.type !== 'leaf' || !record(node.data) || typeof node.data.id !== 'string' || groups.has(node.data.id) || !Array.isArray(node.data.views) || node.data.views.length > 128) { invalid = true; return null; }
    groups.add(node.data.id);
    const views: string[] = [];
    for (const id of node.data.views) {
      if (typeof id !== 'string' || seen.has(id)) { invalid = true; return null; }
      seen.add(id);
      const descriptor = value.panels;
      if (!record(descriptor)) { invalid = true; return null; }
      const saved = descriptor[id];
      if (!record(saved) || saved.id !== id || saved.contentComponent !== WORKSPACE_COMPONENT || saved.params !== undefined || (saved.tabComponent !== undefined && saved.tabComponent !== 'props.defaultTabComponent')) { invalid = true; return null; }
      const panel = allowed.get(id);
      if (!panel) continue;
      views.push(id);
      copiedPanels[id] = { id, contentComponent: WORKSPACE_COMPONENT, title: panel.title, ...(saved.tabComponent ? { tabComponent: saved.tabComponent } : {}) };
    }
    if (!views.length) return null;
    retainedGroups.add(node.data.id);
    return { type: 'leaf', size: node.size, data: { id: node.data.id, views, activeView: views.includes(String(node.data.activeView)) ? node.data.activeView : views[0] } };
  };
  const root = visit(grid.root, 0);
  if (invalid || !root) return null;
  return { grid: { root, width: grid.width, height: grid.height, orientation: grid.orientation }, panels: copiedPanels,
    ...(typeof value.activeGroup === 'string' && retainedGroups.has(value.activeGroup) ? { activeGroup: value.activeGroup } : {}),
  } as unknown as SerializedDockview;
}
export function readWorkspaceLayout(storageKey: string, panels: readonly DockPanelDescriptor[]): SerializedDockview | null {
  try { return sanitizeWorkspaceLayout(JSON.parse(localStorage.getItem(storageKey) ?? 'null'), panels); } catch { return null; }
}
export function addWorkspacePanel(api: DockviewApi, panel: DockPanelDescriptor, placement?: PanelPlacement): void {
  if (api.getPanel(panel.id)) return;
  const position = placement && api.getPanel(placement.referencePanel)
    ? { referencePanel: placement.referencePanel, direction: placement.direction }
    : panel.attachTo && api.getPanel(panel.attachTo)
      ? { referencePanel: panel.attachTo, direction: panel.attachDirection ?? 'right' }
      : { direction: 'right' as const };
  api.addPanel({ id: panel.id, title: panel.title, component: WORKSPACE_COMPONENT, renderer: 'onlyWhenVisible', position, ...(panel.initialWidth ? { initialWidth: panel.initialWidth } : {}) });
}
export function defaultWorkspaceLayout(api: DockviewApi, panels: readonly DockPanelDescriptor[]): void {
  api.clear();
  panels.forEach(panel => addWorkspacePanel(api, panel));
}
