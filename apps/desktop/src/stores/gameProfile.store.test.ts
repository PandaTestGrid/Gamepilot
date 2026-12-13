/** 游戏档案：启用后同步键盘映射摇杆位置。 */
import { beforeEach, describe, expect, it } from 'vitest';

import { useGameProfileStore, type GameProfile } from '@/stores/gameProfile.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';

describe('游戏档案', () => {
  beforeEach(() => {
    useGameProfileStore.setState({ profiles: [], activeId: null });
    useKeyboardMapStore.setState({ center: { x: 0.18, y: 0.8 }, radius: 0.1 });
  });

  it('添加即启用，并把摇杆中心/半径同步给键盘映射', () => {
    const id = useGameProfileStore.getState().add({
      name: '王者荣耀',
      packageName: 'com.tencent.tmgp.sgame',
      note: '',
      joystick: { centerX: 0.12, centerY: 0.86, radius: 0.08 },
    });

    expect(useGameProfileStore.getState().activeId).toBe(id);
    expect(useGameProfileStore.getState().active()?.name).toBe('王者荣耀');
    expect(useKeyboardMapStore.getState().center).toEqual({ x: 0.12, y: 0.86 });
    expect(useKeyboardMapStore.getState().radius).toBe(0.08);
  });

  it('persists disabled joystick geometry and keys and explicitly re-enables on re-add', () => {
    const joystick = { centerX: 0.2, centerY: 0.8, radius: 0.1, keys: { up: 'i', left: 'j', down: 'k', right: 'l' } };
    const store = useGameProfileStore.getState();
    const id = store.add({ name: 'Game', packageName: '', note: '', joystick });
    expect(store.active()?.joystick.enabled).toBeUndefined();
    store.update(id, { joystick: { ...joystick, enabled: false } });
    const persisted = JSON.parse(window.localStorage.getItem('gamepilot.game-profiles.v1') ?? '{}') as { profiles: GameProfile[] };
    expect(persisted.profiles[0]?.joystick).toEqual({ ...joystick, enabled: false });
    store.setActive(null);
    store.setActive(id);
    expect(store.active()?.joystick.enabled).toBe(false);
    store.update(id, { joystick: { ...store.active()!.joystick, enabled: true } });
    expect(store.active()?.joystick).toEqual({ ...joystick, enabled: true });
  });

  it('启用/删除档案会切换当前档案', () => {
    const first = useGameProfileStore.getState().add({
      name: 'A',
      packageName: '',
      note: '',
      joystick: { centerX: 0.2, centerY: 0.8, radius: 0.1 },
    });
    const second = useGameProfileStore.getState().add({
      name: 'B',
      packageName: '',
      note: '',
      joystick: { centerX: 0.3, centerY: 0.7, radius: 0.12 },
    });
    useGameProfileStore.getState().setActive(first);
    expect(useKeyboardMapStore.getState().center.x).toBe(0.2);

    useGameProfileStore.getState().setActive(second);
    useGameProfileStore.getState().remove(second);
    expect(useGameProfileStore.getState().activeId).toBe(first);
  });
});
