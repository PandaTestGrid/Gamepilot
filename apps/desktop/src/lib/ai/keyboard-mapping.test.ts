import { beforeEach, describe, expect, it } from 'vitest';
import { saveKeyboardMapping } from './keyboard-mapping';
import { useGameProfileStore } from '@/stores/gameProfile.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';
beforeEach(() => {
  localStorage.clear();
  useGameProfileStore.setState({
    activeId: 'game',
    profiles: [
      {
        id: 'game',
        name: '游戏',
        packageName: 'com.game',
        note: 'note',
        joystick: { centerX: 0.2, centerY: 0.8, radius: 0.1 },
        buttons: [{ key: 'j', label: '攻击', x: 0.8, y: 0.8 }],
      },
    ],
  });
  useKeyboardMapStore.setState({ enabled: false, editing: false });
});
const button = { key: 'K', label: '跳跃', x: 0.6, y: 0.7 };
describe('AI mapping patches', () => {
  it('merges normalized keys and preserves package, note, and existing actions', () => {
    saveKeyboardMapping({ buttons: [button], enabled: true });
    const result = useGameProfileStore.getState().active();
    expect(result).toMatchObject({ packageName: 'com.game', note: 'note' });
    expect(result?.buttons).toHaveLength(2);
    expect(result?.buttons?.[1]).toMatchObject({ key: 'k' });
    expect(useKeyboardMapStore.getState().enabled).toBe(true);
  });
  it('updates/removes legacy uppercase and alias keys without duplicate mappings', () => {
    useGameProfileStore.getState().update('game', {
      buttons: [
        { ...button, key: 'J' },
        { ...button, key: 'Space' },
        { ...button, key: 'Ctrl' },
      ],
    });
    saveKeyboardMapping({ buttons: [{ ...button, key: 'j' }], removeKeys: ['space', 'control'] });
    expect(useGameProfileStore.getState().active()?.buttons).toEqual([{ ...button, key: 'j' }]);
  });
  it('supports explicit deletion and replacement only when requested', () => {
    saveKeyboardMapping({ buttons: [button], removeKeys: ['J'] });
    expect(useGameProfileStore.getState().active()?.buttons).toHaveLength(1);
    saveKeyboardMapping({ replace: true, buttons: [] });
    expect(useGameProfileStore.getState().active()?.buttons).toEqual([]);
  });
  it('creates and selects a named profile with exact joystick coordinates', () => {
    saveKeyboardMapping({
      name: '新游戏',
      buttons: [button],
      joystick: { centerX: 0.15, centerY: 0.75, radius: 0.08 },
    });
    expect(useGameProfileStore.getState().active()).toMatchObject({
      name: '新游戏',
      joystick: { centerX: 0.15, centerY: 0.75, radius: 0.08 },
    });
    expect(useKeyboardMapStore.getState().center).toEqual({ x: 0.15, y: 0.75 });
  });
  it('preserves disabled state across coordinate edits and re-enables only explicitly', () => {
    const joystick = { centerX: 0.2, centerY: 0.8, radius: 0.1 };
    saveKeyboardMapping({ joystick: { ...joystick, enabled: false } });
    saveKeyboardMapping({ joystick: { ...joystick, centerX: 0.3 } });
    expect(useGameProfileStore.getState().active()?.joystick.enabled).toBe(false);
    saveKeyboardMapping({ joystick: { ...joystick, enabled: true } });
    expect(useGameProfileStore.getState().active()?.joystick.enabled).toBe(true);
  });
  it.each([
    { buttons: [{ ...button, key: 'W' }] },
    { buttons: [button, { ...button, key: 'k' }] },
    { buttons: [{ ...button, x: NaN }] },
    { buttons: [{ ...button, y: 1.1 }] },
    { buttons: [{ ...button, mode: 'invalid' }] },
    { buttons: [button], removeKeys: ['k'] },
    { buttons: [button], enabled: 'true' },
    { joystick: { centerX: 0.1, centerY: 0.2, radius: 0 } },
    { unknown: true },
  ])('invalid patch is atomic: %j', (args) => {
    const before = useGameProfileStore.getState().profiles;
    expect(() => saveKeyboardMapping(args)).toThrow();
    expect(useGameProfileStore.getState().profiles).toBe(before);
    expect(useKeyboardMapStore.getState().enabled).toBe(false);
  });
});
