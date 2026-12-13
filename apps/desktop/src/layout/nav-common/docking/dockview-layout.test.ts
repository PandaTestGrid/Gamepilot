import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DockviewApi } from 'dockview-react';
import { addDockPanel, defaultDockLayout, readDockLayout, restoreDockLayout, DOCKVIEW_STORAGE_SUFFIX } from './dockview-layout';

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });
function fakeApi(fromJSON: (layout: unknown) => void = () => undefined) {
  type Entry = { api: { setConstraints: ReturnType<typeof vi.fn>; setSize: ReturnType<typeof vi.fn>; moveTo: ReturnType<typeof vi.fn> }; group: object };
  const entries = new Map<string, Entry>();
  const addPanel = vi.fn(({ id }: { id: string }) => {
    const panel: Entry = { api: { setConstraints: vi.fn(), setSize: vi.fn(), moveTo: vi.fn() }, group: {} };
    entries.set(id, panel); return panel;
  });
  const clear = vi.fn(() => entries.clear());
  const fromJSONMock = vi.fn(fromJSON);
  const api = { width: 1320, clear, getPanel: (id: string) => entries.get(id), addPanel, fromJSON: fromJSONMock } as unknown as DockviewApi;
  return { api, entries, addPanel, clear, fromJSON: fromJSONMock };
}
const describe_ = (ids: string[]) => ids.map(id => ({ id, title: id }));
const savedLayout = (ids: string[]) => ({
  grid: { orientation: 'HORIZONTAL', width: 1200, height: 800, root: { type: 'branch', size: 1200, data: ids.map(id => ({ type: 'leaf', size: 300, data: { id: `group-${id}`, views: [id], activeView: id } })) } },
  panels: Object.fromEntries(ids.map(id => [id, { id, contentComponent: 'navigation' }])),
});

describe('dock layout defaults', () => {
  it('adds every panel to the right with 200px minimum width and 140px minimum height', () => {
    const { api, entries, addPanel } = fakeApi();
    defaultDockLayout(api, describe_(['map', 'segmentation']));
    expect(addPanel.mock.calls.map(([panel]) => panel.id)).toEqual(['map', 'segmentation']);
    for (const [panel] of addPanel.mock.calls) {
      expect(panel).toMatchObject({ position: { direction: 'right' }, component: 'navigation', renderer: 'onlyWhenVisible' });
      expect(panel).not.toHaveProperty('initialWidth');
    }
    for (const id of ['map', 'segmentation']) expect(entries.get(id)!.api.setConstraints).toHaveBeenCalledWith({ minimumWidth: 200, minimumHeight: 140 });
  });

  it('gives only properties a 320px initial width and 240px minimum width', () => {
    const { api, entries, addPanel } = fakeApi();
    defaultDockLayout(api, describe_(['map', 'properties']));
    expect(addPanel).toHaveBeenCalledWith(expect.objectContaining({ id: 'properties', initialWidth: 320 }));
    expect(entries.get('properties')!.api.setConstraints).toHaveBeenCalledWith({ minimumWidth: 240, minimumHeight: 140 });
    expect(entries.get('properties')!.api.setSize).toHaveBeenCalledWith({ width: 320 });
    expect(entries.get('map')!.api.setSize).toHaveBeenCalledWith({ width: 1000 });
  });

  it('stacks depth below properties and splits the remaining width among the other panels', () => {
    const { api, entries } = fakeApi();
    defaultDockLayout(api, describe_(['map', 'segmentation', 'properties', 'depth']));
    expect(entries.get('depth')!.api.moveTo).toHaveBeenCalledWith({ group: entries.get('properties')!.group, position: 'bottom' });
    for (const id of ['map', 'segmentation']) expect(entries.get(id)!.api.setSize).toHaveBeenCalledWith({ width: 500 });
    expect(entries.get('depth')!.api.setSize).not.toHaveBeenCalled();
    expect(entries.get('properties')!.api.setSize).toHaveBeenCalledWith({ width: 320 });
  });

  it('splits the full width among the other panels without properties and does not stack depth', () => {
    const { api, entries } = fakeApi();
    defaultDockLayout(api, describe_(['map', 'depth', 'segmentation']));
    for (const id of ['map', 'segmentation']) expect(entries.get(id)!.api.setSize).toHaveBeenCalledWith({ width: 660 });
    for (const id of ['map', 'depth', 'segmentation']) expect(entries.get(id)!.api.moveTo).not.toHaveBeenCalled();
  });

  it('clears the previous layout and does not add an existing panel twice', () => {
    const { api, clear, addPanel } = fakeApi();
    defaultDockLayout(api, describe_(['map', 'properties']));
    expect(clear).toHaveBeenCalledTimes(1);
    addDockPanel(api, { id: 'map', title: 'again' });
    expect(addPanel).toHaveBeenCalledTimes(2);
  });
});

describe('readDockLayout', () => {
  it('reads the single serialized layout stored under key + suffix', () => {
    const saved = savedLayout(['map', 'properties', 'depth']);
    localStorage.setItem('embedded-test' + DOCKVIEW_STORAGE_SUFFIX, JSON.stringify(saved));
    expect(DOCKVIEW_STORAGE_SUFFIX).toBe('.simple-dock-v1');
    expect(readDockLayout('embedded-test')).toEqual(saved);
  });

  it('returns undefined without a key, missing, non-object or unparsable data, or unavailable storage', () => {
    localStorage.setItem('k' + DOCKVIEW_STORAGE_SUFFIX, '7');
    expect(readDockLayout()).toBeUndefined();
    expect(readDockLayout('missing')).toBeUndefined();
    expect(readDockLayout('k')).toBeUndefined();
    localStorage.setItem('k' + DOCKVIEW_STORAGE_SUFFIX, '{oops');
    expect(readDockLayout('k')).toBeUndefined();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    expect(readDockLayout('k')).toBeUndefined();
  });
});

describe('restoreDockLayout', () => {
  it('restores a saved layout that matches the panel ids exactly', () => {
    const { api, fromJSON, clear } = fakeApi();
    const saved = savedLayout(['map', 'properties', 'depth']);
    restoreDockLayout(api, describe_(['map', 'properties', 'depth']), saved);
    expect(fromJSON).toHaveBeenCalledWith(saved);
    expect(clear).not.toHaveBeenCalled();
  });

  it('falls back to the default layout when the saved layout is missing or the panel set differs', () => {
    for (const [saved, ids] of [
      [undefined, ['map', 'properties']],
      [savedLayout(['map', 'properties']), ['map', 'properties', 'depth']],
      [savedLayout(['map', 'properties', 'depth']), ['map', 'properties']],
      [savedLayout(['map', 'properties']), ['map', 'segmentation']],
    ] as const) {
      const { api, fromJSON, addPanel } = fakeApi();
      restoreDockLayout(api, describe_([...ids]), saved);
      expect(fromJSON).not.toHaveBeenCalled();
      expect(addPanel.mock.calls.map(([panel]) => panel.id)).toEqual(ids);
    }
  });

  it('falls back to the default layout when the library rejects a well-shaped payload', () => {
    const { api, fromJSON, addPanel } = fakeApi(() => { throw new Error('bad layout'); });
    restoreDockLayout(api, describe_(['map', 'properties']), savedLayout(['map', 'properties']));
    expect(fromJSON).toHaveBeenCalledTimes(1);
    expect(addPanel.mock.calls.map(([panel]) => panel.id)).toEqual(['map', 'properties']);
  });
});
