import { beforeEach, describe, expect, it } from 'vitest';
import { useTargetScreenEditStore } from './targetScreenEdit.store';

beforeEach(() => { useTargetScreenEditStore.getState().setEditing(null); });

describe('target screen edit ownership', () => {
  it('releases only the editor that owns the current device lock', () => {
    const first = useTargetScreenEditStore.getState().setEditing('a');
    const second = useTargetScreenEditStore.getState().setEditing('b');
    first();
    expect(useTargetScreenEditStore.getState().deviceId).toBe('b');
    second();
    expect(useTargetScreenEditStore.getState().deviceId).toBeNull();
  });
  it('does not let stale same-device cleanup clear a replacement editor', () => {
    const first = useTargetScreenEditStore.getState().setEditing('a');
    const second = useTargetScreenEditStore.getState().setEditing('a');
    first();
    expect(useTargetScreenEditStore.getState().deviceId).toBe('a');
    second();
    second();
    expect(useTargetScreenEditStore.getState().deviceId).toBeNull();
  });
});
