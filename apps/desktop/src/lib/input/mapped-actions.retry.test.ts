import { expect, it, vi } from 'vitest';
import { createMappedActions } from './mapped-actions';
import type { GameProfile } from '@/stores/gameProfile.store';
const api = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/lib/rpc/transport', () => ({ rpc: api.rpc }));
it('retries uncertain release on dispose even after failed action compensation', async () => {
  api.rpc.mockRejectedValueOnce(new Error('write')).mockRejectedValueOnce(new Error('release')).mockResolvedValue({});
  const actions = createMappedActions('d', {} as GameProfile);
  await expect(actions.down('w')).rejects.toThrow('write');
  await actions.dispose();
  expect(api.rpc.mock.calls.map(c => c[0] as unknown)).toEqual(['mapping.action', 'mapping.release', 'mapping.release']);
});
