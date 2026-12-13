import { expect, it } from 'vitest';
import { regionColors } from './region-colors';
import { regionNames } from './sdk';

it('assigns a distinct stable color to every recognition region', () => {
  expect(Object.keys(regionColors).sort()).toEqual(Object.keys(regionNames).sort());
  expect(new Set(Object.values(regionColors)).size).toBe(5);
  for (const color of Object.values(regionColors)) expect(color).toMatch(/^#[0-9a-f]{6}$/i);
});
