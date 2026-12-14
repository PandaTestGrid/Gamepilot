import { expect, it, vi } from 'vitest';
import { rpc } from './transport';
import { listExtensions, installExtension, removeExtension, enableExtension, rollbackExtension, loadExtensionPanel, callExtension } from './extensions';
vi.mock('./transport', () => ({ rpc: vi.fn().mockResolvedValue({}) }));
it('uses extension RPC contracts and scopes calls to extension identity', async () => {
  await listExtensions(); expect(rpc).toHaveBeenLastCalledWith('extension.list');
  await installExtension('/tool.zip'); expect(rpc).toHaveBeenLastCalledWith('extension.install', { source: '/tool.zip' });
  await enableExtension('e', false); expect(rpc).toHaveBeenLastCalledWith('extension.enable', { id: 'e', enabled: false });
  await removeExtension('e'); expect(rpc).toHaveBeenLastCalledWith('extension.remove', { id: 'e' });
  await rollbackExtension('e'); expect(rpc).toHaveBeenLastCalledWith('extension.rollback', { id: 'e' });
  await loadExtensionPanel('e', 'p'); expect(rpc).toHaveBeenLastCalledWith('extension.panel', { id: 'e', panel: 'p' });
  await callExtension('e', 'storage.get', {}); expect(rpc).toHaveBeenLastCalledWith('extension.call', { id: 'e', method: 'storage.get', params: {} });
});
