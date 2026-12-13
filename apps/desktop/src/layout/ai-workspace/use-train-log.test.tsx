import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ listen: vi.fn() }));
vi.mock('@/lib/rpc', () => ({ onEngineMessage: mocks.listen }));
import { useTrainLog } from './use-train-log';

it('changing jobs hides previous logs and ignores late events from the old job', () => {
  const handlers: Array<(method: string, params: Record<string, unknown>) => void> = [];
  mocks.listen.mockImplementation((handler: typeof handlers[number]) => {
    handlers.push(handler);
    return Promise.resolve(vi.fn());
  });
  const hook = renderHook(({ id }) => useTrainLog(id), { initialProps: { id: 'old' } });
  act(() => handlers[0]?.('model.train.progress', { jobId: 'old', state: 'cancelled', epoch: 3 }));
  expect(hook.result.current[0]).toContain('cancelled');
  hook.rerender({ id: 'new' });
  expect(hook.result.current).toEqual([]);
  act(() => handlers[0]?.('model.train.progress', { jobId: 'old', state: 'training' }));
  expect(hook.result.current).toEqual([]);
  act(() => handlers[1]?.('model.train.progress', { jobId: 'new', state: 'preparing' }));
  expect(hook.result.current).toHaveLength(1);
  expect(hook.result.current[0]).toContain('preparing');
  expect(hook.result.current[0]).not.toContain('cancelled');
  hook.unmount();
});
