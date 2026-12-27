import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(() => Promise.resolve(undefined)),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));

import {
  closeVoiceHudWindow,
  focusVoiceHudMainWindow,
  hideInkVoiceWindow,
  openVoiceHudWindow,
  showInkVoiceWindow,
} from './voice-hud';

beforeEach(() => {
  mocks.invoke.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('语音浮层窗口控制', () => {
  it('非 Tauri 环境不调用原生命令', async () => {
    await openVoiceHudWindow(true);
    await closeVoiceHudWindow();
    await showInkVoiceWindow(true);
    await hideInkVoiceWindow();
    await focusVoiceHudMainWindow();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('Tauri 环境按参数调用浮层、画笔层与主窗口命令', async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    await openVoiceHudWindow(true);
    await openVoiceHudWindow(false);
    await closeVoiceHudWindow();
    await showInkVoiceWindow(true);
    await showInkVoiceWindow(false);
    await hideInkVoiceWindow();
    await focusVoiceHudMainWindow();
    expect(mocks.invoke.mock.calls).toEqual([
      ['voice_hud_open', { drawer: true }],
      ['voice_hud_open', { drawer: false }],
      ['voice_hud_close'],
      ['voice_ink_show', { drawing: true }],
      ['voice_ink_show', { drawing: false }],
      ['voice_ink_hide'],
      ['focus_main_window'],
    ]);
  });

  it('原生命令失败时向调用方抛出错误', async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    mocks.invoke.mockRejectedValueOnce(new Error('创建屏幕画笔窗口失败'));
    await expect(showInkVoiceWindow(true)).rejects.toThrow('创建屏幕画笔窗口失败');
  });
});
