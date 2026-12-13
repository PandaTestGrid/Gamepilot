import { beforeEach, expect, it, vi } from 'vitest';
import { navScanPause } from './nav';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => undefined)) }));
beforeEach(() => invoke.mockReset());

it.each([true, false])('sets pause to %s and returns the complete scan status', async (paused) => {
  const status = { scanId: 's1', active: true, paused, state: paused ? 'paused' : 'capturing', unchanged: 3, unaligned: 1, skipped: 4 };
  invoke.mockResolvedValue(status);
  expect(await navScanPause('s1', paused)).toEqual(status);
  expect(invoke).toHaveBeenCalledWith('engine_rpc', {
    method: 'nav.scan.pause', params: { scanId: 's1', paused },
  });
});
