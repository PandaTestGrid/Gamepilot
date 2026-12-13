import { expect, it } from 'vitest';
import type { GameProfile } from '@/stores/gameProfile.store';
import { targetMappedControls } from './target-mapped-controls';
const profile: GameProfile = { id: 'p', name: '游戏', packageName: '', note: '', joystick: { centerX: .2, centerY: .7, radius: .1 }, camera: { centerX: .8, centerY: .4, sensitivity: 150 } };
it('uses movement and camera origin from the active keyboard mapping', () => {
  const controls = targetMappedControls(profile);
  expect(controls.error).toBe('');
  expect(controls.joystick).toEqual({ center: [.2, .7], radius: .1 });
  const roi = controls.camera!.roi;
  expect(roi[0] + roi[2] / 2).toBeCloseTo(.8);
  expect(roi[1] + roi[3] / 2).toBeCloseTo(.4);
  expect(controls.camera).toMatchObject({ invertX: true, maxStep: .06 });
});
it('requires configured enabled movement and camera rather than inventing coordinates', () => {
  expect(targetMappedControls(undefined).error).toContain('选择键盘映射');
  expect(targetMappedControls({ ...profile, camera: undefined }).camera).toBeNull();
  expect(targetMappedControls({ ...profile, joystick: { ...profile.joystick, enabled: false } }).joystick).toBeNull();
});
