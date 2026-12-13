import { beforeEach, expect, it, vi } from 'vitest';
import { initialSegmentationConfig, loadSegmentationConfig, saveSegmentationConfig } from './segmentation-config-storage';
beforeEach(() => { localStorage.clear(); vi.restoreAllMocks(); });
it('restores every config field and sample image per device, without runtime state', () => {
  const config = { ...initialSegmentationConfig(), model: 'custom', examples: [{ label: 'nav-ground', rect: [0, 0, .5, .5] as [number, number, number, number], image: 'data:image/png;base64,abc' }], exclusions: [[.1, .2, .3, .4] as [number, number, number, number]] };
  expect(saveSegmentationConfig('a', config)).toBeNull();
  expect(loadSegmentationConfig('a')).toEqual({ config, error: null });
  expect(loadSegmentationConfig('b').config.examples).toEqual([]);
});
it('migrates old labels without guessing purpose or losing samples', () => {
  const legacy = { mode: 'yoloe', conf: .01, textPrompts: [{ label: 'stone', text: 'pavement' }], examples: [{ label: 'stone', rect: [0, 0, .2, .2] }] };
  localStorage.setItem('gamepilot.segmentation.v1:a', JSON.stringify(legacy));
  const restored = loadSegmentationConfig('a');
  expect(restored.error).toBeNull();
  expect(restored.config.categories?.find(item => item.id === 'stone')).toEqual({ id: 'stone', name: 'stone', purpose: 'ignore' });
  expect(restored.config.examples).toEqual(legacy.examples);
});
it('handles malformed json and invalid rectangles without throwing', () => {
  localStorage.setItem('gamepilot.segmentation.v1:a', '{');
  expect(loadSegmentationConfig('a').error).toBeTruthy();
  localStorage.setItem('gamepilot.segmentation.v1:a', JSON.stringify({ ...initialSegmentationConfig(), exclusions: [[0, 0, 9, 2]] }));
  expect(loadSegmentationConfig('a').error).toBeTruthy();
});
it('reports quota failure and preserves the previous saved config', () => {
  saveSegmentationConfig('a', initialSegmentationConfig());
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
  expect(saveSegmentationConfig('a', { ...initialSegmentationConfig(), conf: .8 })).toContain('保存失败');
  expect(loadSegmentationConfig('a').config.conf).toBe(.25);
});
