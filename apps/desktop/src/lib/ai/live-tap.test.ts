import { afterEach, describe, expect, it, vi } from 'vitest';

import { frameChanged, LiveTapGuard, parseTap } from './live-tap';

vi.mock('@/lib/rpc', () => ({ fetchFrameDataUrl: vi.fn(() => Promise.resolve('frame')) }));
vi.mock('./agent-tool-utils', () => ({ sleep: vi.fn() }));
vi.mock('@/stores/session.store', () => ({ useSessionStore: { getState: () => ({ frames: {} }) } }));

const target = parseTap('win', '{"x":0.5,"y":0.5}');
const blank = new Uint8ClampedArray(96 * 54 * 4);
const changed = blank.slice();
changed.fill(200, 4 * (27 * 96 + 45), 4 * (27 * 96 + 52));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('双工点击观测', () => {
  it('区分缺帧、压缩噪声和落点附近变化', () => {
    expect(frameChanged(null, blank, target)).toBeNull();
    expect(frameChanged(blank, blank.map(() => 5), target)).toBe(false);
    expect(frameChanged(blank, changed, target)).toBe(true);
    expect(frameChanged(blank, changed, { x: 0, y: 0 })).toBe(false);
  });

  it('无变化两次后阻止同一点连点，新画面允许重试', async () => {
    vi.stubGlobal('Image', class { async decode() {} });
    let pixels = blank;
    const ctx = { drawImage: vi.fn(), getImageData: () => ({ data: pixels }) };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    const guard = new LiveTapGuard();
    const signal = new AbortController().signal;
    for (let i = 0; i < 2; i++) {
      const observe = await guard.prepare(target);
      expect((await observe(signal)).response).toMatchObject({ sent: true, status: 'unchanged', changed: false });
    }
    await expect(guard.prepare({ ...target, x: 0.51 })).rejects.toThrow('已停止重复点击');
    pixels = changed;
    const observe = await guard.prepare(target);
    pixels = blank;
    expect((await observe(signal)).response).toMatchObject({ status: 'observed_change', changed: true });
  });
});
