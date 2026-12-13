import type { DockviewApi, SerializedDockview } from 'dockview-react';
import { isSimpleDockLayout } from './simple-dock';

export const DOCKVIEW_STORAGE_SUFFIX = '.simple-dock-v1';
export interface DockPanelDescriptor { id: string; title: string }

const PROPERTIES_WIDTH = 320;

/** The saved layout is only checked for shape here; `restoreDockLayout` validates it against the live panel ids. */
export function readDockLayout(key?: string): SerializedDockview | undefined {
  try {
    const value: unknown = key ? JSON.parse(localStorage.getItem(key + DOCKVIEW_STORAGE_SUFFIX) ?? 'null') : null;
    return value && typeof value === 'object' ? value as SerializedDockview : undefined;
  } catch { return undefined; }
}
export function addDockPanel(api: DockviewApi, panel: DockPanelDescriptor): void {
  if (api.getPanel(panel.id)) return;
  const properties = panel.id === 'properties';
  const added = api.addPanel({ id: panel.id, title: panel.title, component: 'navigation', renderer: 'onlyWhenVisible',
    position: { direction: 'right' }, ...(properties ? { initialWidth: PROPERTIES_WIDTH } : {}),
  });
  added.api.setConstraints({ minimumWidth: properties ? 240 : 200, minimumHeight: 140 });
}
export function defaultDockLayout(api: DockviewApi, panels: readonly DockPanelDescriptor[]): void {
  api.clear();
  panels.forEach(panel => addDockPanel(api, panel));
  const properties = api.getPanel('properties');
  const depth = api.getPanel('depth');
  if (properties && depth) depth.api.moveTo({ group: properties.group, position: 'bottom' });
  const main = panels.filter(panel => panel.id !== 'properties' && panel.id !== 'depth');
  const available = api.width - (properties ? PROPERTIES_WIDTH : 0);
  if (available > 0 && main.length) main.forEach(panel => api.getPanel(panel.id)!.api.setSize({ width: available / main.length }));
  properties?.api.setSize({ width: PROPERTIES_WIDTH });
}
export function restoreDockLayout(api: DockviewApi, panels: readonly DockPanelDescriptor[], saved: unknown): void {
  if (isSimpleDockLayout(saved, panels.map(panel => panel.id))) {
    try { api.fromJSON(saved); return; } catch { /* Fall back if the library rejects an otherwise well-shaped payload. */ }
  }
  defaultDockLayout(api, panels);
}
