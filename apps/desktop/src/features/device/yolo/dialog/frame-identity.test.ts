import { expect, it } from 'vitest';
import { matchesAnnotationFrame } from './frame-identity';

it('keeps equal saved images on separate annotation frames', () => {
  const snapshot = { url: 'same', width: 100, height: 100, imageSourceId: 'dataset:1' };
  expect(matchesAnnotationFrame({ image: 'same', imageSourceId: 'dataset:0' }, snapshot)).toBe(false);
  expect(matchesAnnotationFrame({ image: 'same', imageSourceId: 'dataset:1' }, snapshot)).toBe(true);
});
