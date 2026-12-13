import { expect, it } from 'vitest';
import { cursorAfterFrameDeletion } from './frame-deletion';

it('keeps a surviving current frame instead of jumping to the start', () => {
  expect(cursorAfterFrameDeletion([0, 5, 10, 15], [0, 10, 15], 2)).toBe(1);
});
it('selects the next surviving neighbour when deleting the current frame', () => {
  expect(cursorAfterFrameDeletion([0, 5, 10, 15], [0, 15], 2)).toBe(1);
  expect(cursorAfterFrameDeletion([0, 5, 10], [0, 5], 2)).toBe(1);
});
it('handles an emptied timeline', () => {
  expect(cursorAfterFrameDeletion([0], [], 0)).toBe(0);
});
