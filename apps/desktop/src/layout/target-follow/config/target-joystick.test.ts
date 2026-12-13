import { expect, it } from 'vitest';
import { targetJoystickFromRoi, validTargetJoystick } from './target-joystick';

it('normalizes a physical joystick circle by the short edge in both orientations', () => {
  expect(targetJoystickFromRoi([0, 0, .1, .2], 1000, 500).radius).toBe(.1);
  expect(targetJoystickFromRoi([0, 0, .2, .1], 500, 1000).radius).toBe(.1);
});
it('rejects oversized, undersized and non-finite radii instead of clipping', () => {
  for (const radius of [0, .009, .251, .5, NaN, Infinity]) expect(validTargetJoystick({ center: [.5, .5], radius })).toBe(false);
  expect(validTargetJoystick({ center: [.5, .5], radius: .01 })).toBe(true);
  expect(validTargetJoystick({ center: [.5, .5], radius: .25 })).toBe(true);
  expect(() => targetJoystickFromRoi([0, 0, 1, 1], 800, 450)).toThrow('1%–25%');
  expect(() => targetJoystickFromRoi([0, 0, .1, .1], 0, 0)).toThrow('画面尺寸');
});
