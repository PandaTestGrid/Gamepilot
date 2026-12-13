import { describe, expect, it } from 'vitest';
import { cameraSensitivity, cameraSpeedScale } from './camera-sensitivity';

describe('镜头灵敏度', () => {
  it('旧档案默认为100，非法数值不会进入输入速度', () => {
    expect(cameraSensitivity()).toBe(100);
    expect(cameraSensitivity(Number.NaN)).toBe(100);
    expect(cameraSensitivity(-1)).toBe(10);
    expect(cameraSensitivity(500)).toBe(200);
  });
  it('降低灵敏度减慢移动，不改变半屏重置距离', () => {
    expect(cameraSpeedScale(25)).toBe(0.25);
    expect(cameraSpeedScale(100)).toBe(1);
    expect(cameraSpeedScale(200)).toBe(2);
  });
});
