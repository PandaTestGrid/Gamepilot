import type { GameProfile } from '@/stores/gameProfile.store';
import { cameraSpeedScale } from '@/lib/input/camera-sensitivity';
import { validTargetJoystick } from './target-joystick';
import type { TargetFollowConfig } from '@/lib/rpc/nav-target';

export function targetMappedCamera(profile: GameProfile | undefined): NonNullable<TargetFollowConfig['camera']> | null {
  const c = profile?.camera;
  if (!c || ![c.centerX, c.centerY].every(n => Number.isFinite(n) && n > 0 && n < 1)) return null;
  const rx = Math.min(.15, c.centerX, 1 - c.centerX);
  const ry = Math.min(.15, c.centerY, 1 - c.centerY);
  return { roi: [c.centerX - rx, c.centerY - ry, rx * 2, ry * 2], invertX: true, maxStep: Math.max(.01, .04 * cameraSpeedScale(c.sensitivity)) };
}
/** Movement and camera are independent keyboard-mapping controls. */
export function targetMappedControls(profile: GameProfile | undefined) {
  const camera = targetMappedCamera(profile);
  if (!profile) return { joystick: null, camera, error: '请先选择键盘映射' };
  const j = profile.joystick;
  const candidate = { center: [j.centerX, j.centerY] as const, radius: j.radius };
  const joystick = j.enabled !== false && validTargetJoystick(candidate) ? candidate : null;
  return { joystick, camera, error: !joystick ? '当前键盘映射的移动配置无效' : !camera ? '请在键盘映射中配置镜头' : '' };
}
