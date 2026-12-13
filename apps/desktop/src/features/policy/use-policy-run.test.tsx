import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/policy/policy-rpc', () => ({ policyRunStart: vi.fn(), policyRunStop: vi.fn(), policyRunStatus: vi.fn() }));
import { policyRunStart, policyRunStatus } from '@/lib/policy/policy-rpc';
import type { PolicyRunState } from '@/lib/policy/policy-rpc';
import { usePolicyRun } from './use-policy-run';

const idle: PolicyRunState = { running: false, workflowRoot: '/wf', runId: '', status: 'idle' };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => { vi.resetAllMocks(); vi.mocked(policyRunStatus).mockResolvedValue(idle); });
afterEach(() => { vi.useRealTimers(); });

describe('策略引擎运行态同步', () => {
  it('切设备后不采用旧设备迟到的status响应', async () => {
    const late = deferred<PolicyRunState>();
    vi.mocked(policyRunStatus).mockReturnValueOnce(late.promise);
    const { result, rerender } = renderHook(({ device }) => usePolicyRun(device, '/wf'), { initialProps: { device: 'old' } });
    rerender({ device: 'new' });
    await waitFor(() => expect(result.current.ready).toBe(true));
    await act(async () => { late.resolve({ ...idle, running: true, runId: 'old-run' }); await late.promise; });
    expect(result.current.running).toBe(false);
  });

  it('命令成功后不被早先status覆盖', async () => {
    const late = deferred<PolicyRunState>();
    const { result } = renderHook(() => usePolicyRun('dev', '/wf'));
    await waitFor(() => expect(result.current.ready).toBe(true));
    vi.useFakeTimers();
    vi.mocked(policyRunStatus).mockReturnValueOnce(late.promise);
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    vi.mocked(policyRunStart).mockResolvedValue({ ...idle, running: true, runId: 'new-run' });
    await act(async () => { await result.current.start(); });
    await act(async () => { late.resolve(idle); await late.promise; });
    expect(result.current.running).toBe(true);
    expect(result.current.state?.runId).toBe('new-run');
  });

  it('无设备不轮询，无静默伪运行', () => {
    const { result } = renderHook(() => usePolicyRun(undefined, '/wf'));
    expect(result.current.ready).toBe(false);
    expect(policyRunStatus).not.toHaveBeenCalled();
  });
});
