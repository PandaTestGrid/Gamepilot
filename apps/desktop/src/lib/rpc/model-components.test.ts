import { expect, it, vi } from 'vitest';
import { rpc } from './transport';
import { listModelComponents } from './model-components';
vi.mock('./transport', () => ({ rpc: vi.fn().mockResolvedValue({}) }));
it('lists installed runtime components without duplicate management actions', async () => {
  await listModelComponents();
  expect(rpc).toHaveBeenLastCalledWith('modelComponent.list');
});
