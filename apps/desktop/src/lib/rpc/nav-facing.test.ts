import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_NAV_FACING, detectNavFacing, sampleNavFacingColor } from './nav';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => undefined)) }));
beforeEach(() => invoke.mockReset());

it('sends current unsaved facing configuration and receives the detection snapshot', async () => {
  const result = { mapId: 'm1', found: false, image: 'data:image/png;base64,snapshot', width: 80, height: 40 };
  invoke.mockResolvedValue(result);
  const config = { ...DEFAULT_NAV_FACING, offset: 30 };
  expect(await detectNavFacing('m1', { deviceId: 'dev', config })).toEqual(result);
  expect(invoke).toHaveBeenCalledWith('engine_rpc', {
    method: 'nav.facing', params: { id: 'm1', deviceId: 'dev', config },
  });
});

it('samples the displayed snapshot rather than another device frame', async () => {
  invoke.mockResolvedValue({ rgb: [1, 2, 3], hex: '#010203' });
  await sampleNavFacingColor('m1', 'dev', 0.25, 0.75, 'data:image/png;base64,snapshot');
  expect(invoke).toHaveBeenCalledWith('engine_rpc', {
    method: 'nav.facing.sample',
    params: { id: 'm1', deviceId: 'dev', x: 0.25, y: 0.75, image: 'data:image/png;base64,snapshot' },
  });
});
