import { afterEach, describe, expect, it } from 'vitest';
import { useNavigationStore } from './navigation.store';

const store = () => useNavigationStore.getState();
afterEach(() => store().cancelRoiPick());

describe('ROI picker ownership', () => {
  it('does not let a superseded request cancel the newer picker before its microtask settles', async () => {
    const old = store().requestRoiPick();
    const newer = store().requestRoiPick();
    store().cancelRoiPick(old);
    expect(store().roiPickActive).toBe(true);
    await expect(old).resolves.toBeNull();
    store().commitRoi([0, 0, .5, .5]);
    await expect(newer).resolves.toEqual([0, 0, .5, .5]);
  });
  it('cancels the matching owner and keeps no-argument Escape cancellation compatible', async () => {
    const request = store().requestRoiPick();
    store().cancelRoiPick(request);
    await expect(request).resolves.toBeNull();
    expect(store().roiPickActive).toBe(false);
    const next = store().requestRoiPick();
    store().cancelRoiPick();
    await expect(next).resolves.toBeNull();
    expect(store().roiPickActive).toBe(false);
  });
});
