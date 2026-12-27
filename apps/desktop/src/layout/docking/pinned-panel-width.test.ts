import { describe, expect, it } from 'vitest';

import {
  clampPinnedWidth,
  clearPinnedWidth,
  isSashAdjacentToGroup,
  PINNED_MAX_WIDTH,
  PINNED_MIN_WIDTH,
  readPinnedWidth,
  writePinnedWidth,
} from './pinned-panel-width';

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: (key) => { data.delete(key); },
  };
}

describe('受保护的面板宽度', () => {
  it('宽度限制在合理范围并取整', () => {
    expect(clampPinnedWidth(100)).toBe(PINNED_MIN_WIDTH);
    expect(clampPinnedWidth(900)).toBe(PINNED_MAX_WIDTH);
    expect(clampPinnedWidth(311.6)).toBe(312);
    expect(clampPinnedWidth(Number.NaN)).toBe(PINNED_MIN_WIDTH);
  });

  it('记住用户拖出来的宽度，可读取和清除', () => {
    const storage = memoryStorage();
    expect(readPinnedWidth(storage, 'dock', 'workspace', 280)).toBe(280);
    writePinnedWidth(storage, 'dock', 'workspace', 352.4);
    expect(readPinnedWidth(storage, 'dock', 'workspace', 280)).toBe(352);
    clearPinnedWidth(storage, 'dock', 'workspace');
    expect(readPinnedWidth(storage, 'dock', 'workspace', 280)).toBe(280);
  });

  it('识别分隔条是否贴着面板组边缘', () => {
    const verticalSash = { left: 1378, right: 1382, top: 0, bottom: 800, width: 4, height: 800 };
    expect(isSashAdjacentToGroup(verticalSash, { left: 1380, right: 1660, top: 0, bottom: 800, width: 280, height: 800 })).toBe(true);
    expect(isSashAdjacentToGroup(verticalSash, { left: 512, right: 1380, top: 0, bottom: 800, width: 868, height: 800 })).toBe(true);
    expect(isSashAdjacentToGroup(verticalSash, { left: 0, right: 512, top: 0, bottom: 800, width: 512, height: 800 })).toBe(false);
    const horizontalSash = { left: 0, right: 500, top: 698, bottom: 702, width: 500, height: 4 };
    expect(isSashAdjacentToGroup(horizontalSash, { left: 0, right: 500, top: 702, bottom: 800, width: 500, height: 98 })).toBe(true);
    expect(isSashAdjacentToGroup(horizontalSash, { left: 0, right: 500, top: 0, bottom: 200, width: 500, height: 200 })).toBe(false);
  });
});
