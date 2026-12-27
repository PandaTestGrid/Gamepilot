import { describe, expect, it } from 'vitest';

import { mouthTargetFromSamples, nextMouthLevel, syntheticMouthTarget } from './mouth';

function tone(amplitude: number, length = 512): Float32Array {
  const samples = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    samples[index] = amplitude * Math.sin((index / length) * Math.PI * 2);
  }
  return samples;
}

describe('实时口型包络', () => {
  it('静音时闭嘴', () => {
    expect(mouthTargetFromSamples(new Float32Array(0))).toBe(0);
    expect(mouthTargetFromSamples(new Float32Array(512))).toBe(0);
  });

  it('小声只微张，正常说话张到最大', () => {
    expect(mouthTargetFromSamples(tone(0.01))).toBeCloseTo(0.1, 1);
    expect(mouthTargetFromSamples(tone(0.5))).toBe(1);
  });

  it('张嘴比合嘴快，避免音节之间抖动', () => {
    const opening = nextMouthLevel(0, 1, 35);
    const closing = nextMouthLevel(1, 0, 35);
    expect(opening).toBeGreaterThan(0.6);
    expect(closing).toBeGreaterThan(opening);
    expect(nextMouthLevel(0.3, 1, 0)).toBe(0.3);
  });

  it('无音频预览的合成口型保持在合理范围', () => {
    for (const now of [0, 130, 260, 390, 520, 777]) {
      const value = syntheticMouthTarget(now);
      expect(value).toBeGreaterThanOrEqual(0.16);
      expect(value).toBeLessThanOrEqual(0.68);
    }
  });
});
