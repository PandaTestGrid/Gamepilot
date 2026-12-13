import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { loadNavigationTabState, useMapLibrary } from './use-map-library';

const api = vi.hoisted(() => ({ list: vi.fn(), load: vi.fn(), save: vi.fn(), remove: vi.fn() }));
vi.mock('@/lib/rpc', () => ({ DEFAULT_NAV_FACING: {}, DEFAULT_NAV_PROCESSING: {}, listNavMaps: api.list, loadNavMap: api.load, saveNavMap: api.save, deleteNavMap: api.remove, previewNavMap: vi.fn() }));
const summaries = ['m92', 'm91', 'm90'].map(id => ({ id, name: `地图 ${id.slice(1)}`, width: 10, height: 10, waypointCount: 0, updatedAt: '' }));
beforeEach(() => {
  localStorage.clear(); vi.clearAllMocks();
  api.list.mockResolvedValue({ maps: summaries });
  api.load.mockImplementation((id: string) => Promise.resolve({ map: { id, processing: {}, waypoints: [] }, preview: '' }));
});

it('opens only the latest document initially and retains the complete saved library', async () => {
  const { result } = renderHook(() => useMapLibrary());
  await waitFor(() => expect(result.current.map?.id).toBe('m92'));
  expect(result.current.maps).toHaveLength(3);
  expect([...result.current.closedMapIds]).toEqual(['m91', 'm90']);
  expect(api.remove).not.toHaveBeenCalled();
});

it('preserves close-all across remount without loading or deleting stored maps and explicitly reopens', async () => {
  const first = renderHook(() => useMapLibrary());
  await waitFor(() => expect(first.result.current.map?.id).toBe('m92'));
  await act(async () => {
    await first.result.current.closeCurrentMap();
    first.result.current.setClosedMapIds(new Set(summaries.map(item => item.id)));
  });
  first.unmount(); api.load.mockClear();
  const second = renderHook(() => useMapLibrary());
  await waitFor(() => expect(second.result.current.maps).toHaveLength(3));
  expect(second.result.current.map).toBeNull();
  expect(api.load).not.toHaveBeenCalled();
  await act(() => second.result.current.selectMap('m91'));
  expect(second.result.current.closedMapIds.has('m91')).toBe(false);
  second.unmount();
  const third = renderHook(() => useMapLibrary());
  await waitFor(() => expect(third.result.current.map?.id).toBe('m91'));
  expect(api.remove).not.toHaveBeenCalled();
});

it('isolates project layouts and rejects corrupt or invalid storage shapes', async () => {
  localStorage.setItem('gamepilot.navigation.tabs.v1.default', '{bad');
  expect(loadNavigationTabState('default')).toEqual({ closed: [] });
  localStorage.setItem('gamepilot.navigation.tabs.v1.other', JSON.stringify({ closed: ['m92', 'm91', 'm90', null, 42] }));
  const hook = renderHook(({ project }) => useMapLibrary(project), { initialProps: { project: 'default' } });
  await waitFor(() => expect(hook.result.current.map?.id).toBe('m92'));
  hook.rerender({ project: 'other' });
  await waitFor(() => expect(hook.result.current.maps).toHaveLength(3));
  expect(hook.result.current.map).toBeNull();
  hook.rerender({ project: 'default' });
  await waitFor(() => expect(hook.result.current.map?.id).toBe('m92'));
  expect(api.remove).not.toHaveBeenCalled();
});

it('opens newly saved maps without reopening closed saved maps', async () => {
  const hook = renderHook(() => useMapLibrary());
  await waitFor(() => expect(hook.result.current.map?.id).toBe('m92'));
  api.list.mockResolvedValue({ maps: [{ ...summaries[0], id: 'saved-copy' }, ...summaries] });
  await act(() => hook.result.current.refresh('saved-copy'));
  expect(hook.result.current.map?.id).toBe('saved-copy');
  expect([...hook.result.current.closedMapIds]).toEqual(['m91', 'm90']);
  expect(api.remove).not.toHaveBeenCalled();
});
