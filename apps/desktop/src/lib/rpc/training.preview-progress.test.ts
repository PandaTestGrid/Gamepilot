import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ subscribe: vi.fn(), rpc: vi.fn() }));
vi.mock('./transport', () => ({ onEngineMessage: mocks.subscribe, rpc: mocks.rpc }));
import { observeDatasetPreview } from './training';

describe('dataset preview progress notifications', () => {
  it('accepts real scan/hash counters only for the matching request', async () => {
    const dispose = vi.fn();
    mocks.subscribe.mockResolvedValue(dispose);
    const report = vi.fn();
    const unlisten = await observeDatasetPreview('request-1', report);
    const handler = mocks.subscribe.mock.calls.at(-1)![0] as (method: string, params: Record<string, unknown>) => void;
    const send = (value: Record<string, unknown>) => handler('model.dataset.preview.progress', { requestId: 'request-1', ...value });
    send({ phase: 'scan', completed: 1, total: 3 });
    send({ phase: 'hash', completed: 5, total: 20 });
    send({ phase: 'complete', completed: 20, total: 20 });
    expect(report.mock.calls.map(([value]) => value as unknown)).toEqual([
      { phase: 'scan', completed: 1, total: 3 },
      { phase: 'hash', completed: 5, total: 20 },
      { phase: 'complete', completed: 20, total: 20 },
    ]);
    send({ requestId: 'other', phase: 'hash', completed: 20, total: 20 });
    send({ phase: 'hash', completed: 21, total: 20 });
    send({ phase: 'hash', completed: null, total: null });
    send({ phase: 'unknown', completed: 1, total: 2 });
    expect(report).toHaveBeenCalledTimes(3);
    unlisten();
    expect(dispose).toHaveBeenCalledOnce();
  });
});
