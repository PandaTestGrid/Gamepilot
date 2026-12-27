import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(() => Promise.resolve(undefined)),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));

import { useVoiceHudStore } from '@/stores/voiceHud.store';

import { focusVoiceHudMainWindow, setVoiceHudVisible } from './voice-hud';

beforeEach(() => {
  window.localStorage.clear();
  useVoiceHudStore.setState({ visible: false });
  mocks.invoke.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('语音浮层窗口控制', () => {
  it('非 Tauri 环境只更新偏好，不调用原生命令', async () => {
    await setVoiceHudVisible(true);
    expect(useVoiceHudStore.getState().visible).toBe(true);
    expect(mocks.invoke).not.toHaveBeenCalled();
    await setVoiceHudVisible(false);
    expect(useVoiceHudStore.getState().visible).toBe(false);
  });

  it('Tauri 环境先调用窗口命令，失败时不改偏好，成功后支持主窗口聚焦', async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    mocks.invoke.mockRejectedValueOnce(new Error('创建语音浮层失败'));
    await expect(setVoiceHudVisible(true)).rejects.toThrow('创建语音浮层失败');
    expect(useVoiceHudStore.getState().visible).toBe(false);

    mocks.invoke.mockResolvedValue(undefined);
    await setVoiceHudVisible(true);
    expect(mocks.invoke).toHaveBeenCalledWith('voice_hud_open');
    expect(useVoiceHudStore.getState().visible).toBe(true);
    expect(window.localStorage.getItem('gamepilot.voice-hud.v1')).toBe('1');

    await setVoiceHudVisible(false);
    expect(mocks.invoke).toHaveBeenCalledWith('voice_hud_close');
    expect(useVoiceHudStore.getState().visible).toBe(false);

    await focusVoiceHudMainWindow();
    expect(mocks.invoke).toHaveBeenCalledWith('focus_main_window');
  });
});
