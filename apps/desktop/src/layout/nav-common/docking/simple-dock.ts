import type { DockviewApi, DockviewWillDropEvent, DockviewWillShowOverlayLocationEvent, PositionResolver, SerializedDockview } from 'dockview-react';

type Edge = 'left' | 'right' | 'top' | 'bottom';
type Shape = { id: string } | { axis: string; children: Shape[] };
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Accept only the small grid we can keep visible: one view per leaf, at most two splits deep. */
export function isSimpleDockLayout(value: unknown, ids: readonly string[]): value is SerializedDockview {
  if (!record(value) || !record(value.grid) || !record(value.panels)) return false;
  if (Object.keys(value).some(key => !['grid', 'panels', 'activeGroup', 'floatingGroups', 'popoutGroups', 'edgeGroups'].includes(key))) return false;
  if (['floatingGroups', 'popoutGroups'].some(key => value[key] !== undefined && (!Array.isArray(value[key]) || value[key].length))) return false;
  if (value.edgeGroups !== undefined && (!record(value.edgeGroups) || Object.keys(value.edgeGroups).length)) return false;
  const grid = value.grid;
  if (!['HORIZONTAL', 'VERTICAL'].includes(String(grid.orientation)) || !['width', 'height'].every(key => typeof grid[key] === 'number' && Number.isFinite(grid[key]) && grid[key] >= 0)) return false;
  const views = new Set<string>(), groups = new Set<string>();
  const visit = (node: unknown, depth: number): boolean => {
    if (!record(node) || depth > 2 || typeof node.size !== 'number' || !Number.isFinite(node.size) || node.size < 0) return false;
    if (node.type === 'branch') return Array.isArray(node.data) && node.data.length >= (depth === 0 ? 1 : 2) && node.data.length <= ids.length && node.data.every(child => visit(child, depth + 1));
    if (node.type !== 'leaf' || !record(node.data)) return false;
    const data = node.data;
    if (typeof data.id !== 'string' || groups.has(data.id) || data.hideHeader || data.tabGroups || !Array.isArray(data.views) || data.views.length !== 1) return false;
    const id: unknown = data.views[0];
    if (typeof id !== 'string' || !ids.includes(id) || views.has(id) || (data.activeView !== undefined && data.activeView !== id)) return false;
    groups.add(data.id); views.add(id); return true;
  };
  if (!visit(grid.root, 0) || views.size !== ids.length || Object.keys(value.panels).length !== ids.length || (value.activeGroup !== undefined && (typeof value.activeGroup !== 'string' || !groups.has(value.activeGroup)))) return false;
  const panels = value.panels;
  return ids.every(id => { const panel = panels[id]; return record(panel) && panel.id === id && panel.contentComponent === 'navigation' && panel.params === undefined && (panel.tabComponent === undefined || panel.tabComponent === 'props.defaultTabComponent'); });
}

export const edgeOnlyResolver: PositionResolver = {
  resolve({ x, y, width, height, zones }) {
    if (width <= 0 || height <= 0 || x < 0 || y < 0 || x > width || y > height) return null;
    const distances: [Edge, number][] = [['left', x / width], ['right', 1 - x / width], ['top', y / height], ['bottom', 1 - y / height]];
    const nearest = distances.filter(([edge, distance]) => zones.has(edge) && distance <= 0.25).sort((a, b) => a[1] - b[1])[0];
    return nearest ? { position: nearest[0] } : null;
  },
};

function shape(layout: SerializedDockview): Shape {
  const visit = (node: SerializedDockview['grid']['root'], axis: string): Shape => !Array.isArray(node.data)
    ? { id: node.data.id } : { axis, children: node.data.map(child => visit(child, axis === 'HORIZONTAL' ? 'VERTICAL' : 'HORIZONTAL')) };
  return visit(layout.grid.root, layout.grid.orientation);
}
function canonical(axis: string, children: Shape[]): Shape | null {
  const flat = children.flatMap(child => 'axis' in child && child.axis === axis ? child.children : [child]);
  return flat.length === 1 ? flat[0]! : flat.length ? { axis, children: flat } : null;
}
function remove(node: Shape, id: string): Shape | null {
  return 'id' in node ? node.id === id ? null : node : canonical(node.axis, node.children.map(child => remove(child, id)).filter((child): child is Shape => !!child));
}

/** Predict the normalized tree after removal, so moving a nested leaf out is not falsely rejected. */
export function allowsSimpleDrop(layout: SerializedDockview, source: string, target: string | undefined, edge: Edge): boolean {
  if (source === target) return false;
  const tree = shape(layout), remaining = remove(tree, source);
  if (!remaining || JSON.stringify(tree) === JSON.stringify(remaining)) return false;
  const axis = edge === 'left' || edge === 'right' ? 'HORIZONTAL' : 'VERTICAL';
  const insert = (node: Shape): Shape => canonical(axis, edge === 'left' || edge === 'top' ? [{ id: source }, node] : [node, { id: source }])!;
  let found = target === undefined;
  const atTarget = (node: Shape): Shape => {
    if ('id' in node) { if (node.id === target) { found = true; return insert(node); } return node; }
    return canonical(node.axis, node.children.map(atTarget))!;
  };
  const next = target === undefined ? insert(remaining) : atTarget(remaining);
  const depth = (node: Shape): number => 'id' in node ? 0 : 1 + Math.max(...node.children.map(depth));
  return found && depth(next) <= 2;
}

export function guardSimpleDrop(api: DockviewApi, event: DockviewWillDropEvent | DockviewWillShowOverlayLocationEvent): void {
  const data = event.getData();
  const source = data && api.groups.find(group => group.id === data.groupId);
  const panel = source?.panels.find(panel => data?.panelId === panel.id) ?? (data?.panelId === null ? source?.panels[0] : undefined);
  const edge = event.position;
  if (!data || data.viewId !== api.id || !source || source.panels.length !== 1 || !panel || event.edgeGroup ||
    (event.kind !== 'content' && event.kind !== 'edge') || (event.kind === 'content' && !event.group) || edge === 'center' ||
    !allowsSimpleDrop(api.toJSON(), source.id, event.kind === 'edge' ? undefined : event.group?.id, edge)) event.preventDefault();
}
