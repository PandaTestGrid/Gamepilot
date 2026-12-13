import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useMapLibrary } from './use-map-library';
const api = vi.hoisted(() => ({ list: vi.fn(), load: vi.fn(), save: vi.fn() }));
vi.mock('@/lib/rpc', () => ({ DEFAULT_NAV_FACING: {}, DEFAULT_NAV_PROCESSING: {}, listNavMaps: api.list, loadNavMap: api.load, saveNavMap: api.save, deleteNavMap: vi.fn(), previewNavMap: vi.fn() }));
beforeEach(() => { vi.resetAllMocks(); api.load.mockImplementation((id: string) => Promise.resolve({ map: { id, processing: {}, waypoints: [] }, preview: id })); });
it('passes project filters to the backend and restores preferred map only inside the filtered list', async () => {
 api.list.mockImplementation((project: string) => Promise.resolve({ maps: project === 'a' ? [{ id: 'a1' }, { id: 'a2' }] : [{ id: 'b1' }] }));
 const hook = renderHook(({ project, preferred }) => useMapLibrary(project, preferred), { initialProps: { project: 'a', preferred: 'a2' } });
 await waitFor(() => expect(hook.result.current.map?.id).toBe('a2'));
 hook.rerender({ project: 'b', preferred: 'a2' }); await waitFor(() => expect(hook.result.current.map?.id).toBe('b1'));
 expect(api.list).toHaveBeenCalledWith('b'); expect(hook.result.current.maps.map(item => item.id)).toEqual(['b1']);
});
it('rejects late project list replies after a fast A B A switch', async () => {
 let resolve!: (value: { maps: { id: string }[] }) => void;
 api.list.mockImplementationOnce(() => new Promise(done => { resolve = done; })).mockImplementation((project: string) => Promise.resolve({ maps: [{ id: `${project}-fresh` }] }));
 const hook = renderHook(({ project }) => useMapLibrary(project), { initialProps: { project: 'a' } });
 await waitFor(() => expect(api.list).toHaveBeenCalledOnce());
 hook.rerender({ project: 'b' }); await waitFor(() => expect(hook.result.current.map?.id).toBe('b-fresh'));
 hook.rerender({ project: 'a' }); await waitFor(() => expect(hook.result.current.map?.id).toBe('a-fresh'));
 await act(async () => { resolve({ maps: [{ id: 'a-stale' }] }); await Promise.resolve(); });
 expect(hook.result.current.map?.id).toBe('a-fresh'); expect(hook.result.current.maps.map(item => item.id)).toEqual(['a-fresh']);
});
