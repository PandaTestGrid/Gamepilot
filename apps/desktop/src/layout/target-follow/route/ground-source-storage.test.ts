import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_GROUND_SOURCE, loadGroundSource, saveGroundSource } from './ground-source-storage';

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

it('defaults to geometry, the source that needs no segmentation', () => {
  expect(DEFAULT_GROUND_SOURCE).toBe('geometry');
  expect(loadGroundSource()).toBe('geometry');
});
it('returns what was saved', () => {
  for (const source of ['segmentation', 'fused', 'geometry'] as const) {
    saveGroundSource(source);
    expect(loadGroundSource()).toBe(source);
  }
});
it.each(['', 'magic', 'GEOMETRY', '{"a":1}'])('ignores the stored value %j and uses the default', value => {
  localStorage.setItem('gamepilot.nav.groundSource.v1', value);
  expect(loadGroundSource()).toBe('geometry');
});
it('survives unavailable storage in both directions', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
  expect(loadGroundSource()).toBe('geometry');
  expect(() => saveGroundSource('fused')).not.toThrow();
});
