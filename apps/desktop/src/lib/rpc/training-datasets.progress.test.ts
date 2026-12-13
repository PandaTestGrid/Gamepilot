import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ subscribe: vi.fn(), rpc: vi.fn() }));
vi.mock('./transport', () => ({ onEngineMessage: mocks.subscribe, rpc: mocks.rpc }));
import { observeTrainingDatasetLoad } from './training-datasets';

describe('dataset load progress notifications', () => {
  it('filters request identities and accepts actual counts and unmeasured phases', async () => {
    const dispose = vi.fn();
    mocks.subscribe.mockResolvedValue(dispose);
    const report = vi.fn();
    const unlisten = await observeTrainingDatasetLoad('dataset', 'request', report);
    const handler = mocks.subscribe.mock.calls.at(-1)![0] as (method: string, params: Record<string, unknown>) => void;
    const send = (value: Record<string, unknown>) => handler('training.dataset.load.progress', { datasetId: 'dataset', requestId: 'request', ...value });
    send({ phase: 'metadata', completed: null, total: null });
    send({ phase: 'assets', completed: 2, total: 8 });
    send({ phase: 'recordings', completed: null, total: null });
    send({ phase: 'complete', completed: 8, total: 8 });
    expect(report.mock.calls.map(([value]) => value as unknown)).toEqual([
      { phase: 'metadata', completed: 0, total: 0 },
      { phase: 'assets', completed: 2, total: 8 },
      { phase: 'recordings', completed: 0, total: 0 },
      { phase: 'complete', completed: 8, total: 8 },
    ]);
    send({ requestId: 'old', phase: 'assets', completed: 8, total: 8 });
    send({ datasetId: 'other', phase: 'assets', completed: 8, total: 8 });
    send({ phase: 'assets', completed: 9, total: 8 });
    send({ phase: 'assets', completed: null, total: null });
    expect(report).toHaveBeenCalledTimes(4);
    unlisten();
    expect(dispose).toHaveBeenCalledOnce();
  });
});
