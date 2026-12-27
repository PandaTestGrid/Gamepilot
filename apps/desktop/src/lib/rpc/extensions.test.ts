import { expect, it, vi } from 'vitest';
import { rpc } from './transport';
import {
  enableExtension,
  installExtension,
  invokeExtension,
  listExtensions,
  loadExtensionView,
  removeExtension,
  rollbackExtension,
  runExtensionAction,
  runExtensionCommand,
} from './extensions';

vi.mock('./transport', () => ({ rpc: vi.fn().mockResolvedValue({}) }));

it('uses extension RPC contracts and scopes calls to extension identity', async () => {
  await listExtensions();
  expect(rpc).toHaveBeenLastCalledWith('extension.list');
  await installExtension('/tool.zip');
  expect(rpc).toHaveBeenLastCalledWith('extension.install', { source: '/tool.zip' });
  await enableExtension('e', false);
  expect(rpc).toHaveBeenLastCalledWith('extension.enable', { id: 'e', enabled: false });
  await removeExtension('e');
  expect(rpc).toHaveBeenLastCalledWith('extension.remove', { id: 'e' });
  await rollbackExtension('e');
  expect(rpc).toHaveBeenLastCalledWith('extension.rollback', { id: 'e' });
  await runExtensionCommand('e', 'refresh', { a: 1 });
  expect(rpc).toHaveBeenLastCalledWith('extension.command', { id: 'e', command: 'refresh', args: { a: 1 } });
  await loadExtensionView('e', 'main', { count: 1 });
  expect(rpc).toHaveBeenLastCalledWith('extension.view', { id: 'e', view: 'main', state: { count: 1 } });
  await runExtensionAction('e', 'main', 'inc', { value: 2 }, { count: 1 });
  expect(rpc).toHaveBeenLastCalledWith('extension.action', {
    id: 'e',
    view: 'main',
    action: 'inc',
    values: { value: 2 },
    state: { count: 1 },
  });
  await invokeExtension('e', 'echo', { x: 1 });
  expect(rpc).toHaveBeenLastCalledWith('extension.invoke', { id: 'e', method: 'echo', params: { x: 1 } });
});
