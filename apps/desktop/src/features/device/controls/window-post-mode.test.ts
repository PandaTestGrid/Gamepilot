import { describe, expect, it } from 'vitest';

import {
  isMacWindowUri,
  isWindowsWindowUri,
  macWindowPostModeFromUri,
  withMacWindowPostMode,
} from './window-post-mode';

describe('本机窗口输入方式 URI', () => {
  it('macOS 默认后台 pid，post=global 才切前台', () => {
    expect(macWindowPostModeFromUri('Mac:///?window=89')).toBe('pid');
    expect(macWindowPostModeFromUri('Mac:///?window=89&post=pid')).toBe('pid');
    expect(macWindowPostModeFromUri('Mac:///?window=89&post=global')).toBe('global');
  });

  it('macOS 前台写入 post=global，切回后台会去掉参数且不重复叠加', () => {
    expect(withMacWindowPostMode('Mac:///?window=89', 'global')).toBe('Mac:///?window=89&post=global');
    expect(withMacWindowPostMode('Mac:///?window=89&post=global', 'global')).toBe(
      'Mac:///?window=89&post=global',
    );
    expect(withMacWindowPostMode('Mac:///?window=89&post=global', 'pid')).toBe('Mac:///?window=89');
  });

  it('按 URI 区分 Windows 与 macOS', () => {
    expect(isWindowsWindowUri('Windows:///?hwnd=1')).toBe(true);
    expect(isWindowsWindowUri('Mac:///?window=1')).toBe(false);
    expect(isMacWindowUri('Mac:///?window=1')).toBe(true);
    expect(isMacWindowUri('Windows:///?hwnd=1')).toBe(false);
  });
});
