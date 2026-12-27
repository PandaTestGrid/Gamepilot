import { describe, expect, it } from 'vitest';

import { normalizePressKey } from '@/lib/ai/key-normalization';

describe('press_key 键名归一化', () => {
  it('Android 将通用编辑键映射到引擎支持的名字', () => {
    expect(normalizePressKey('android', 'Backspace')).toBe('delete');
    expect(normalizePressKey('android', 'del')).toBe('delete');
    expect(normalizePressKey('android', 'Return')).toBe('enter');
    expect(normalizePressKey('android', 'Escape')).toBe('back');
  });

  it('Windows 保留自己的 backspace 和 escape', () => {
    expect(normalizePressKey('windows', 'Backspace')).toBe('backspace');
    expect(normalizePressKey('windows', 'Escape')).toBe('escape');
  });

  it('Windows 组合键保持加号格式', () => {
    expect(normalizePressKey('windows', 'Ctrl+Shift+N')).toBe('ctrl+shift+n');
    expect(normalizePressKey('windows', 'Win+E')).toBe('win+e');
  });
});
