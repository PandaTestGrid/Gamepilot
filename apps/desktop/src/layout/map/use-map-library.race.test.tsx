import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { useMapLibrary } from './use-map-library';
import { DEFAULT_NAV_FACING, DEFAULT_NAV_PROCESSING } from '@/lib/rpc/nav';

const api = vi.hoisted(() => ({ list: vi.fn(), load: vi.fn(), save: vi.fn() }));
vi.mock('@/lib/rpc', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listNavMaps: api.list,
  loadNavMap: api.load,
  saveNavMap: api.save,
}));

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it('an earlier save response cannot replace a newer local facing edit', async () => {
  const map = {
    id: 'race-map', name: '测试', width: 100, height: 100,
    createdAt: '', updatedAt: '', waypoints: [], minimapRoi: null,
    processing: DEFAULT_NAV_PROCESSING, facing: DEFAULT_NAV_FACING,
  };
  api.list.mockResolvedValue({ maps: [{ ...map, waypointCount: 0 }] });
  api.load.mockResolvedValue({ map, preview: '', previewWidth: 100, previewHeight: 100 });
  let completeSave!: (value: { map: typeof map }) => void;
  api.save.mockImplementationOnce(() => new Promise((resolve) => { completeSave = resolve; }))
    .mockResolvedValue({ map });
  const { result, unmount } = renderHook(() => useMapLibrary());
  await waitFor(() => expect(result.current.map?.id).toBe('race-map'));
  vi.useFakeTimers();
  act(() => result.current.saveFacing({ offset: 10 }));
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  expect(api.save).toHaveBeenCalledTimes(1);
  act(() => result.current.saveFacing({ offset: 20 }));
  await act(async () => {
    completeSave({ map: { ...map, facing: { ...DEFAULT_NAV_FACING, offset: 10 } } });
    await Promise.resolve();
  });
  expect(result.current.map?.facing?.offset).toBe(20);
  unmount();
});
