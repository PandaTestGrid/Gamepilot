/**
 * 方向 / 角度向量：AI 工具的纯几何换算。
 */
import { asText } from './agent-tool-utils';

const DIRECTION_VECTORS: Record<string, readonly [number, number]> = {
  up: [0, -1],
  down: [0, 1],
  left: [-1, 0],
  right: [1, 0],
  up_right: [Math.SQRT1_2, -Math.SQRT1_2],
  down_right: [Math.SQRT1_2, Math.SQRT1_2],
  down_left: [-Math.SQRT1_2, Math.SQRT1_2],
  up_left: [-Math.SQRT1_2, -Math.SQRT1_2],
  w: [0, -1],
  s: [0, 1],
  a: [-1, 0],
  d: [1, 0],
  wd: [Math.SQRT1_2, -Math.SQRT1_2],
  wa: [-Math.SQRT1_2, -Math.SQRT1_2],
  sd: [Math.SQRT1_2, Math.SQRT1_2],
  sa: [-Math.SQRT1_2, Math.SQRT1_2],
};

export function directionVector(raw: unknown): readonly [number, number] | null {
  const key = asText(raw).trim().toLowerCase().replace(/[-+]/g, '_');
  if (DIRECTION_VECTORS[key]) {
    return DIRECTION_VECTORS[key];
  }
  if (/^[wasd]{2,4}$/.test(key)) {
    let dx = 0;
    let dy = 0;
    for (const char of key) {
      const vector = DIRECTION_VECTORS[char];
      if (vector) {
        dx += vector[0];
        dy += vector[1];
      }
    }
    if (dx !== 0 || dy !== 0) {
      const length = Math.hypot(dx, dy);
      return [dx / length, dy / length];
    }
  }
  return null;
}

/** 3D 摇杆角度：0=正前（屏幕上方），顺时针 0..360 → 归一化屏幕方向。 */
export function angleVector(deg: number): readonly [number, number] {
  const rad = (deg * Math.PI) / 180;
  return [Math.sin(rad), -Math.cos(rad)];
}
