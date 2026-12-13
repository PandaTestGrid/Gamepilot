import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useFollowHeading } from './use-follow-heading';
import type { PerceptionController } from './use-perception';
afterEach(() => vi.useRealTimers());
it('observes saved heading automatically without starting motion and stops when inactive', () => {
  vi.useFakeTimers();
  const detect = vi.fn();
  const p = { profile: { roi: [0,0,.1,.1], activeTargetId: 'a', targets: [{ id: 'a', samples: [{}] }] }, detect, dirty: false, live: false, error: null, observing: false, loading: false, saving: false, editingFrame: null } as unknown as PerceptionController;
  const view = renderHook(({ enabled }) => useFollowHeading(p, enabled), { initialProps: { enabled: true } });
  expect(detect).toHaveBeenCalledOnce();
  act(() => { vi.advanceTimersByTime(250); });
  expect(detect).toHaveBeenCalledTimes(2);
  view.rerender({ enabled: false });
  act(() => { vi.advanceTimersByTime(1000); });
  expect(detect).toHaveBeenCalledTimes(2);
});
