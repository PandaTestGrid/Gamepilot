import { beforeEach, describe, expect, it } from 'vitest';

import { useKeyboardMapStore } from '@/stores/keyboardMap.store';

describe('keyboard map pressed action state', () => {
  beforeEach(() => {
    useKeyboardMapStore.setState({
      enabled: true,
      editing: false,
      pressedKeys: [],
      vector: { dx: 0, dy: 0 },
    });
  });

  it('accepts readonly keys and copies the caller array', () => {
    const keys = ['j', ' '];
    const readonlyKeys: readonly string[] = keys;
    useKeyboardMapStore.getState().setPressedKeys(readonlyKeys);
    keys.push('k');
    expect(useKeyboardMapStore.getState().pressedKeys).toEqual(['j', ' ']);
  });

  it.each([false, true])('setEnabled(%s) clears pressed keys and direction', (enabled) => {
    useKeyboardMapStore.setState({ pressedKeys: ['j'], vector: { dx: 1, dy: 0 }, editing: true });
    useKeyboardMapStore.getState().setEnabled(enabled);
    expect(useKeyboardMapStore.getState()).toMatchObject({
      enabled,
      editing: enabled,
      pressedKeys: [],
      vector: { dx: 0, dy: 0 },
    });
  });

  it.each([false, true])('setEditing(%s) clears pressed keys and direction', (editing) => {
    useKeyboardMapStore.setState({ pressedKeys: ['j'], vector: { dx: 1, dy: 0 } });
    useKeyboardMapStore.getState().setEditing(editing);
    expect(useKeyboardMapStore.getState()).toMatchObject({
      editing,
      pressedKeys: [],
      vector: { dx: 0, dy: 0 },
    });
  });

  it('cannot enter editing while disabled', () => {
    useKeyboardMapStore.setState({ enabled: false, pressedKeys: ['j'] });
    useKeyboardMapStore.getState().setEditing(true);
    expect(useKeyboardMapStore.getState()).toMatchObject({ editing: false, pressedKeys: [] });
  });
});
