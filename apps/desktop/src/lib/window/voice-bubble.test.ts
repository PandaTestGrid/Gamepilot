import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(() => Promise.resolve(undefined)),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));

import { hideVoiceBubbleWindow, showVoiceBubbleWindow } from './voice-bubble';

beforeEach(() => {
  mocks.invoke.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('对话气泡窗口控制', () => {
  it('非 Tauri 环境不调用原生命令', async () => {
    await showVoiceBubbleWindow();
    await hideVoiceBubbleWindow();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('Tauri 环境调用显示/隐藏命令', async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    await showVoiceBubbleWindow();
    await hideVoiceBubbleWindow();
    expect(mocks.invoke.mock.calls).toEqual([['voice_bubble_show'], ['voice_bubble_hide']]);
  });
});
