import { expect, it } from 'vitest';
import { updateAvoidanceConfig, validateAvoidanceConfig } from './avoidance-config';
import { defaultAvoidance } from '@/lib/rpc/avoidance-types';
it('normalizes legacy partial configs without adding a mask flag', () => {
  expect(validateAvoidanceConfig({})).toEqual(defaultAvoidance);
  expect(validateAvoidanceConfig({ nearThreshold: 30 })).toEqual({ ...defaultAvoidance, nearThreshold: 30 });
  expect(defaultAvoidance).not.toHaveProperty('maskEnabled');
});
it.each([true, false])('preserves explicit maskEnabled=%s through validation and numeric edits', (maskEnabled) => {
  const config = validateAvoidanceConfig({ maskEnabled });
  expect(config).toEqual({ ...defaultAvoidance, maskEnabled });
  expect(updateAvoidanceConfig(config, 'nearThreshold', 30).maskEnabled).toBe(maskEnabled);
  expect(updateAvoidanceConfig(config, 'maskEnabled', !maskEnabled).maskEnabled).toBe(!maskEnabled);
});
it.each([null, 0, 1, 'false', [], {}])('rejects nonboolean maskEnabled=%j', (maskEnabled) => {
  expect(() => validateAvoidanceConfig({ maskEnabled })).toThrow('maskEnabled');
});
it.each([{ maskLeft: .9 }, { maskTop: 1 }, { maskRight: NaN }])('validates disabled geometry %j', (geometry) => {
  expect(() => validateAvoidanceConfig({ maskEnabled: false, ...geometry })).toThrow('avoidance');
});
it.each([null, [], true, { unknown: 1 }, { nearThreshold: true }, { roiTop: Infinity }, { obstacleRatio: 0 }, { minValidRatio: 0 }, { nearThreshold: 50 }])('rejects invalid configs %j', (config) => {
  expect(() => validateAvoidanceConfig(config)).toThrow('avoidance');
});
it('preserves edited bound while moving its opposite to a valid ordered value', () => {
  for (const [low, high] of [['maskLeft', 'maskRight'], ['maskTop', 'maskBottom'], ['roiTop', 'roiBottom']] as const) {
    const a = updateAvoidanceConfig(defaultAvoidance, low, 1);
    expect(a[low]).toBeLessThan(a[high]);
    const b = updateAvoidanceConfig(a, high, 0);
    expect(b[low]).toBeLessThan(b[high]);
    expect(b[low]).toBeGreaterThanOrEqual(0);
  }
});
it('repairs already inverted state and keeps warning at least near', () => {
  const a = updateAvoidanceConfig({ ...defaultAvoidance, maskLeft: .9, maskRight: .3 }, 'nearThreshold', 70);
  expect(a.maskLeft).toBeLessThan(a.maskRight);
  expect(a.warningThreshold).toBe(70);
});
