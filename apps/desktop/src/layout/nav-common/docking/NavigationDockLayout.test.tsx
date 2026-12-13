import { StrictMode, useEffect, useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DockviewApi, DockviewWillDropEvent, DockviewWillShowOverlayLocationEvent, PanelTransfer } from 'dockview-react';
import { NavigationDockLayout, type NavigationDockPanel } from './NavigationDockLayout';
import { DOCKVIEW_STORAGE_SUFFIX, readDockLayout } from './dockview-layout';
import { allowsSimpleDrop, edgeOnlyResolver, guardSimpleDrop, isSimpleDockLayout } from './simple-dock';
import dockCss from './navigation-dock.css?raw';

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });
const mounts = vi.fn();
function Counter({ id }: { id: string }): ReactNode {
  const [count, setCount] = useState(0);
  useEffect(() => { mounts(id); return () => { mounts(`unmount-${id}`); }; }, [id]);
  return <button onClick={() => setCount(count + 1)}>{id}:{count}</button>;
}
const makePanels = (ids: readonly string[]): NavigationDockPanel[] => ids.map(id => ({ id, title: id === 'depth' ? '深度预览' : id, content: <Counter id={id} /> }));
const ids = ['map', 'properties', 'depth'];
const panels = makePanels(ids);
const KEY = 'dock-test';
const STORAGE = KEY + DOCKVIEW_STORAGE_SUFFIX;
function renderDock(list: NavigationDockPanel[] = panels, storageKey: string | null = KEY) {
  const add = vi.spyOn(DockviewApi.prototype, 'addPanel');
  const restore = vi.spyOn(DockviewApi.prototype, 'fromJSON');
  const addStart = add.mock.contexts.length, restoreStart = restore.mock.contexts.length;
  const view = render(<NavigationDockLayout panels={list} storageKey={storageKey ?? undefined} />);
  return { view, api: (add.mock.contexts[addStart] ?? restore.mock.contexts[restoreStart]) as DockviewApi };
}
const topology = (value: unknown): string => JSON.stringify(value, (key, entry: unknown) => key === 'size' ? undefined : entry);
const viewsOf = (node: { data: unknown }): string[] | undefined => Array.isArray(node.data) ? undefined : (node.data as { views: string[] }).views;
/** Moves depth to the far left of the grid (panel ids as in `ids`). */
function depthFirst(api: DockviewApi): void {
  act(() => api.getPanel('depth')!.api.moveTo({ group: api.getPanel('map')!.group, position: 'left' }));
}
/** Dockview reports layout changes asynchronously, so wait until the stored layout matches the live one. */
const storedLayoutMatches = (key: string, api: DockviewApi) => waitFor(() => expect(topology(readDockLayout(key)?.grid.root)).toBe(topology(api.toJSON().grid.root)));
function rootChildren(api: DockviewApi) {
  const root = api.toJSON().grid.root;
  if (!Array.isArray(root.data)) throw new Error('expected split');
  return root.data;
}

describe('NavigationDockLayout installed Dockview integration', () => {
  it('enables pointer docking with sashes and no dropdown, close controls or cyan stripe', () => {
    const { view, api } = renderDock();
    expect(api.dndCapabilities).toMatchObject({ pointer: true });
    expect(view.container.querySelectorAll('.dv-groupview')).toHaveLength(3);
    expect(view.container.querySelector('.dv-sash')).not.toBeNull();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(view.container.querySelector('.dv-default-tab')).toBeNull();
    expect(screen.queryByRole('button', { name: /close|popout|恢复默认布局/i })).not.toBeInTheDocument();
    expect(dockCss).not.toMatch(/box-shadow/);
  });

  it('shows every panel by default with properties above depth beside the remaining panels', () => {
    const { api, view } = renderDock();
    act(() => api.layout(1200, 800));
    expect(api.panels.map(panel => panel.id).sort()).toEqual([...ids].sort());
    expect(view.container.querySelectorAll('.dv-groupview')).toHaveLength(3);
    for (const name of ['map:0', 'properties:0', 'depth:0']) expect(screen.getByRole('button', { name })).toBeVisible();
    expect(screen.getByText('深度预览')).toBeVisible();
    const root = rootChildren(api);
    expect(root).toHaveLength(2);
    expect(viewsOf(root[0]!)).toEqual(['map']);
    const stacked = root[1]!.data;
    expect(Array.isArray(stacked) && stacked.map(node => viewsOf(node))).toEqual([['properties'], ['depth']]);
    expect(api.getPanel('properties')!.api.width).toBeGreaterThanOrEqual(240);
    expect(isSimpleDockLayout(api.toJSON(), ids)).toBe(true);
  });

  it('permits depth edge moves around properties but rejects centre merges', () => {
    const { api } = renderDock();
    act(() => api.layout(1200, 800));
    const depth = api.getPanel('depth')!, properties = api.getPanel('properties')!;
    for (const position of ['left', 'right', 'top', 'bottom'] as const) {
      expect(allowsSimpleDrop(api.toJSON(), depth.group.id, properties.group.id, position)).toBe(true);
      act(() => depth.api.moveTo({ group: properties.group, position }));
      expect(isSimpleDockLayout(api.toJSON(), ids)).toBe(true);
    }
    const getData = () => new PanelTransfer(api.id, depth.group.id, 'depth');
    const event = new DockviewWillDropEvent({ api, group: properties.group, kind: 'content', position: 'center', nativeEvent: new MouseEvent('drop') as DragEvent, getData });
    guardSimpleDrop(api, event); expect(event.defaultPrevented).toBe(true);
  });

  it('allows all edge permutations, full-height panels and map below properties', () => {
    const { api } = renderDock();
    act(() => api.layout(1200, 800));
    const map = api.getPanel('map')!, properties = api.getPanel('properties')!, depth = api.getPanel('depth')!;
    expect(allowsSimpleDrop(api.toJSON(), map.group.id, properties.group.id, 'bottom')).toBe(true);
    act(() => map.api.moveTo({ group: properties.group, position: 'bottom' }));
    expect(isSimpleDockLayout(api.toJSON(), ids)).toBe(true);
    for (const position of ['left', 'right', 'top', 'bottom'] as const) {
      expect(allowsSimpleDrop(api.toJSON(), map.group.id, depth.group.id, position)).toBe(true);
      act(() => map.api.moveTo({ group: depth.group, position }));
      expect(isSimpleDockLayout(api.toJSON(), ids)).toBe(true);
    }
    act(() => depth.api.moveTo({ group: map.group, position: 'bottom' }));
    act(() => properties.api.moveTo({ group: map.group, position: 'right' }));
    expect(isSimpleDockLayout(api.toJSON(), ids)).toBe(true);
    expect(api.width).toBe(1200);
    expect(api.height).toBe(800);
  });

  it('keeps exact connected portal DOM and local state across docking and remount restoration', async () => {
    mounts.mockClear();
    const { api, view } = renderDock();
    const map = screen.getByRole('button', { name: 'map:0' });
    const properties = screen.getByRole('button', { name: 'properties:0' });
    const depth = screen.getByRole('button', { name: 'depth:0' });
    fireEvent.click(map); fireEvent.click(depth);
    act(() => api.getPanel('map')!.api.moveTo({ group: api.getPanel('properties')!.group, position: 'bottom' }));
    expect(screen.getByRole('button', { name: 'map:1' })).toBe(map);
    depthFirst(api);
    expect(screen.getByRole('button', { name: 'depth:1' })).toBe(depth);
    expect(properties.isConnected).toBe(true);
    for (const button of [map, properties, depth]) expect(button).toBeVisible();
    const saved = topology(api.toJSON().grid.root);
    expect(mounts.mock.calls.map(call => String(call[0]))).toEqual(ids);
    await storedLayoutMatches(KEY, api);
    view.unmount();
    const next = renderDock();
    expect(topology(next.api.toJSON().grid.root)).toBe(saved);
    expect(isSimpleDockLayout(next.api.toJSON(), ids)).toBe(true);
  });

  it('restores the saved layout when remounted with the same storageKey', async () => {
    const { api, view } = renderDock();
    depthFirst(api);
    const saved = api.toJSON();
    await storedLayoutMatches(KEY, api);
    expect(JSON.parse(localStorage.getItem(STORAGE)!)).toHaveProperty('grid');
    view.unmount();
    const next = renderDock();
    expect(topology(next.api.toJSON().grid.root)).toBe(topology(saved.grid.root));
    expect(viewsOf(rootChildren(next.api)[0]!)).toEqual(['depth']);
  });

  it('keeps layouts of different storage keys independent and does not persist without a key', async () => {
    const first = renderDock(panels, 'dock-a');
    depthFirst(first.api);
    await storedLayoutMatches('dock-a', first.api);
    first.view.unmount();
    const other = renderDock(panels, 'dock-b');
    expect(viewsOf(rootChildren(other.api)[0]!)).toEqual(['map']);
    other.view.unmount();
    const anonymous = renderDock(panels, null);
    depthFirst(anonymous.api);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(Object.keys(localStorage).sort()).toEqual(['dock-a', 'dock-b'].map(key => key + DOCKVIEW_STORAGE_SUFFIX));
    expect(viewsOf(rootChildren(renderDock(panels, 'dock-a').api)[0]!)).toEqual(['depth']);
  });

  it('discards the saved layout and falls back to the default when the panel set changes', async () => {
    const first = renderDock();
    depthFirst(first.api);
    await storedLayoutMatches(KEY, first.api);
    expect(viewsOf(rootChildren(first.api)[0]!)).toEqual(['depth']);
    first.view.unmount();
    const expanded = makePanels([...ids, 'segmentation']);
    const reference = renderDock(expanded, 'reference');
    const expected = topology(reference.api.toJSON().grid.root);
    reference.view.unmount();
    const next = renderDock(expanded);
    expect(next.api.panels.map(panel => panel.id).sort()).toEqual([...ids, 'segmentation'].sort());
    expect(topology(next.api.toJSON().grid.root)).toBe(expected);
    expect(isSimpleDockLayout(next.api.toJSON(), [...ids, 'segmentation'])).toBe(true);
    expect(isSimpleDockLayout(readDockLayout(KEY), [...ids, 'segmentation'])).toBe(true);
  });

  it('falls back to the default layout when panels grow after mount without remounting existing panels', () => {
    mounts.mockClear();
    const { api, view } = renderDock();
    depthFirst(api);
    const map = screen.getByRole('button', { name: 'map:0' });
    const expanded = makePanels([...ids, 'segmentation']);
    view.rerender(<NavigationDockLayout panels={expanded} storageKey={KEY} />);
    expect(api.panels.map(panel => panel.id).sort()).toEqual([...ids, 'segmentation'].sort());
    expect(viewsOf(rootChildren(api)[0]!)).toEqual(['map']);
    expect(screen.getByRole('button', { name: 'map:0' })).toBe(map);
    expect(screen.getByRole('button', { name: 'segmentation:0' })).toBeVisible();
    expect(mounts.mock.calls.map(call => String(call[0]))).toEqual([...ids, 'segmentation']);
  });

  it('focuses one panel without remounting others or replacing the saved layout', () => {
    mounts.mockClear();
    const { api, view } = renderDock();
    act(() => api.layout(1200, 800));
    const map = screen.getByRole('button', { name: 'map:0' });
    const properties = screen.getByRole('button', { name: 'properties:0' });
    const depth = screen.getByRole('button', { name: 'depth:0' });
    fireEvent.click(properties);
    act(() => api.getPanel('map')!.api.moveTo({ group: api.getPanel('properties')!.group, position: 'bottom' }));
    const saved = topology(api.toJSON().grid.root);
    view.rerender(<NavigationDockLayout panels={panels} focusPanel="map" storageKey={KEY} />);
    expect(api.panels.map(panel => panel.id)).toEqual(['map']);
    expect(screen.getByRole('button', { name: 'map:0' })).toBe(map);
    expect(map).toBeVisible();
    expect(properties).not.toBeVisible();
    expect(depth).not.toBeVisible();
    expect(properties.isConnected).toBe(true);
    expect(topology(readDockLayout(KEY)!.grid.root)).toBe(saved);
    view.rerender(<NavigationDockLayout panels={panels} storageKey={KEY} />);
    expect(topology(api.toJSON().grid.root)).toBe(saved);
    expect(screen.getByRole('button', { name: 'properties:1' })).toBe(properties);
    expect(screen.getByRole('button', { name: 'depth:0' })).toBe(depth);
    expect(mounts.mock.calls.map(call => String(call[0]))).toEqual(ids);
  });

  it('rejects merges, tab/header reorder, foreign data and edge groups using installed cancelable events', () => {
    const { api } = renderDock();
    const source = api.getPanel('map')!.group, group = api.getPanel('properties')!.group;
    const getData = () => new PanelTransfer(api.id, source.id, 'map');
    for (const kind of ['tab', 'header_space', 'content', 'edge'] as const) {
      const event = new DockviewWillDropEvent({ api, group, kind, position: 'center', nativeEvent: new MouseEvent('drop') as DragEvent, getData });
      guardSimpleDrop(api, event); expect(event.defaultPrevented).toBe(true);
    }
    const overlay = new DockviewWillShowOverlayLocationEvent(Object.assign(new DockviewWillDropEvent({ api, group, kind: 'content', position: 'center', nativeEvent: new MouseEvent('dragover') as DragEvent, getData }), { edge: false }) as unknown as ConstructorParameters<typeof DockviewWillShowOverlayLocationEvent>[0], { api, group, kind: 'content', panel: undefined, getData });
    guardSimpleDrop(api, overlay); expect(overlay.defaultPrevented).toBe(true);
    const valid = new DockviewWillDropEvent({ api, group, kind: 'content', position: 'bottom', nativeEvent: new MouseEvent('drop') as DragEvent, getData });
    guardSimpleDrop(api, valid); expect(valid.defaultPrevented).toBe(false);
    const foreign = new DockviewWillDropEvent({ api, group, kind: 'content', position: 'bottom', nativeEvent: new MouseEvent('drop') as DragEvent, getData: () => new PanelTransfer('foreign', source.id, 'map') });
    guardSimpleDrop(api, foreign); expect(foreign.defaultPrevented).toBe(true);
  });

  it('validates single-view leaves and rejects deep, merged, missing and auxiliary layouts', () => {
    const { api } = renderDock();
    const layout = api.toJSON();
    expect(isSimpleDockLayout(layout, ids)).toBe(true);
    for (const field of ['floatingGroups', 'popoutGroups', 'edgeGroups', 'maximizedGroup']) {
      expect(isSimpleDockLayout({ ...layout, [field]: [{ id: 'bad' }] }, ids)).toBe(false);
    }
    const leaf = { type: 'leaf', size: 100, data: { id: 'merged', views: ids } };
    expect(isSimpleDockLayout({ ...layout, grid: { ...layout.grid, root: leaf } }, ids)).toBe(false);
    expect(isSimpleDockLayout(layout, ['map', 'properties'])).toBe(false);
    expect(isSimpleDockLayout(layout, [...ids, 'segmentation'])).toBe(false);
    const root = { type: 'branch', size: 100, data: [{ type: 'branch', size: 100, data: [layout.grid.root, leaf] }, leaf] };
    expect(isSimpleDockLayout({ ...layout, grid: { ...layout.grid, root } }, ids)).toBe(false);
  });

  it('supports a single panel as a plain layout', () => {
    const only = makePanels(['map']);
    const { api } = renderDock(only);
    expect(api.panels.map(panel => panel.id)).toEqual(['map']);
    expect(isSimpleDockLayout(api.toJSON(), ['map'])).toBe(true);
    expect(screen.getByRole('button', { name: 'map:0' })).toBeVisible();
  });

  it('ignores old presets and corrupt data, survives StrictMode and unavailable storage', async () => {
    localStorage.setItem(KEY + '.presets-v1', '{"preset":"map"}');
    localStorage.setItem(STORAGE, '{"panels":{}}');
    const view = render(<StrictMode><NavigationDockLayout panels={panels} storageKey={KEY} /></StrictMode>);
    await waitFor(() => expect(screen.getByRole('button', { name: 'map:0' })).toBeVisible());
    expect(screen.getByRole('button', { name: 'depth:0' })).toBeVisible();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    view.rerender(<StrictMode><NavigationDockLayout panels={panels} focusPanel="map" storageKey={KEY} /></StrictMode>);
    expect(screen.getByText('properties:0')).not.toBeVisible();
    expect(localStorage.getItem(KEY + '.presets-v1')).toBe('{"preset":"map"}');
  });

  it('falls back to the default layout for unparsable or wrong-shaped stored data and unreadable storage', () => {
    const reference = renderDock(panels, 'reference');
    const expected = topology(reference.api.toJSON().grid.root);
    reference.view.unmount();
    for (const value of ['not json', '[]', '{"route":{}}', '{"grid":{},"panels":{}}']) {
      localStorage.setItem(STORAGE, value);
      const { api, view } = renderDock();
      expect(topology(api.toJSON().grid.root)).toBe(expected);
      view.unmount();
    }
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    const { api } = renderDock();
    expect(topology(api.toJSON().grid.root)).toBe(expected);
  });
});

it('resolves only permitted outer quarters, never the center', () => {
  const base = { width: 100, height: 100, zones: new Set(['left', 'right', 'top', 'bottom', 'center'] as const), event: new MouseEvent('move') as PointerEvent };
  expect(edgeOnlyResolver.resolve({ ...base, x: 50, y: 50 })).toBeNull();
  for (const [x, y, position] of [[5, 50, 'left'], [95, 50, 'right'], [50, 5, 'top'], [50, 95, 'bottom']] as const) expect(edgeOnlyResolver.resolve({ ...base, x, y })).toEqual({ position });
  expect(edgeOnlyResolver.resolve({ ...base, x: 5, y: 50, zones: new Set(['center']) })).toBeNull();
});
