import { expect, it, vi, beforeEach } from 'vitest';
import { createMappedActions } from './mapped-actions';
import type { GameProfile } from '@/stores/gameProfile.store';
const api = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/lib/rpc/transport', () => ({ rpc: api.rpc }));
const profile = { id: 'p' } as GameProfile;
beforeEach(() => { vi.clearAllMocks(); api.rpc.mockResolvedValue({}); });
it('serializes mapped down/up/heartbeat and never sends touch geometry', async () => {
  const actions = createMappedActions('d', profile);
  await actions.down('arrowleft'); await actions.heartbeat(); await actions.up('arrowleft'); await actions.dispose();
  expect(api.rpc.mock.calls.map(c => c[0] as unknown)).toEqual(['mapping.action','mapping.heartbeat','mapping.action','mapping.release']);
  expect(api.rpc.mock.calls[0]?.[1]).toMatchObject({ deviceId: 'd', profile, key: 'arrowleft', phase: 'down' });
});
it('cancels unsent down and rotates owner after release', async () => {
  const actions = createMappedActions('d', profile);
  const pending = actions.down('w'); const release = actions.release();
  await pending; await release;
  expect(api.rpc.mock.calls.map(c => c[0] as unknown)).toEqual(['mapping.release']);
  const oldOwner: unknown = (api.rpc.mock.calls[0]?.[1] as { owner?: string } | undefined)?.owner;
  await actions.down('w');
  expect((api.rpc.mock.calls[1]?.[1] as { owner?: string } | undefined)?.owner).not.toBe(oldOwner);
  await actions.dispose();
});
it('soft camera rejection preserves held movement and its heartbeat without releasing owner', async () => {
  const actions = createMappedActions('d', profile);
  await actions.down('w');
  api.rpc.mockResolvedValueOnce({ ok: true, accepted: false, reason: 'camera_busy', message: '镜头自动校正中' });
  expect(await actions.down('arrowleft')).toEqual({ accepted: false, reason: 'camera_busy', message: '镜头自动校正中' });
  await actions.up('arrowleft'); await actions.heartbeat(); await actions.up('w');
  expect(api.rpc.mock.calls.map(c => c[0] as unknown)).toEqual(['mapping.action','mapping.action','mapping.heartbeat','mapping.action']);
  expect(api.rpc.mock.calls[3]?.[1]).toMatchObject({ key: 'w', phase: 'up' });
  await actions.dispose();
});
it('failed action releases its owner and prevents orphan up', async () => {
  api.rpc.mockRejectedValueOnce(new Error('input failed'));
  const actions = createMappedActions('d', profile);
  await expect(actions.down('w')).rejects.toThrow('input failed');
  await actions.up('w');
  expect(api.rpc.mock.calls.map(c => c[0] as unknown)).toEqual(['mapping.action','mapping.release']);
  await actions.dispose();
});
