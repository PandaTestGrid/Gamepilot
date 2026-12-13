import type { NormRect } from '@/types';

export interface TargetJoystick { readonly center: readonly [number, number]; readonly radius: number }
export const JOYSTICK_RANGE_ERROR = '摇杆半径须为画面短边的 1%–25%，请重新框选';
export function validTargetJoystick(value: TargetJoystick | null): boolean {
  return !!value && value.center.every(n => Number.isFinite(n) && n >= 0 && n <= 1) && Number.isFinite(value.radius) && value.radius >= .01 && value.radius <= .25;
}
export function targetJoystickFromRoi(roi: NormRect, width: number, height: number): TargetJoystick {
  if (![width, height].every(n => Number.isFinite(n) && n > 0)) throw new Error('无法读取画面尺寸，请重试框选');
  const joystick: TargetJoystick = { center: [roi[0] + roi[2] / 2, roi[1] + roi[3] / 2], radius: Math.min(roi[2] * width, roi[3] * height) / (2 * Math.min(width, height)) };
  if (!validTargetJoystick(joystick)) throw new Error(JOYSTICK_RANGE_ERROR);
  return joystick;
}
