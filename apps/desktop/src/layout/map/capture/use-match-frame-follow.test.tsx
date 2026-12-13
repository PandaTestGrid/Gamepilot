import { renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useMatchFrameFollow } from './use-match-frame-follow';

it('follows accepted matches outside the viewport but leaves visible matches stable', () => {
  const element = document.createElement('div');
  Object.defineProperties(element, { clientWidth: { value: 400 }, clientHeight: { value: 300 } });
  element.scrollTo = (options: ScrollToOptions | number = {}, top?: number) => {
    element.scrollLeft = typeof options === 'number' ? options : options.left ?? 0;
    element.scrollTop = typeof options === 'number' ? top ?? 0 : options.top ?? 0;
  };
  const ref = { current: element };
  const { rerender } = renderHook(({ x, y, active }) => useMatchFrameFollow(ref, active, x, y, 100, 100),
    { initialProps: { x: 50, y: 50, active: true } });
  expect(element.scrollTop).toBe(0);
  rerender({ x: 500, y: 600, active: true });
  expect(element.scrollLeft).toBe(224);
  expect(element.scrollTop).toBe(424);
  rerender({ x: 0, y: 0, active: false });
  expect(element.scrollTop).toBe(424);
  rerender({ x: 0, y: 0, active: true });
  expect(element.scrollLeft).toBe(0);
  expect(element.scrollTop).toBe(0);
});
