import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(() => Promise.resolve(undefined)),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));

import { VoiceBubbleOverlay } from '@/components/VoiceBubbleOverlay';
import {
  DEFAULT_VOICE_HUD_SETTINGS,
  VOICE_HUD_CHANNEL,
  type VoiceHudBubble,
  type VoiceHudMessage,
  type VoiceHudSnapshot,
} from '@/lib/voice/hud-state';

class FakeChannel {
  static all: FakeChannel[] = [];
  static posted: unknown[] = [];
  private handlers: ((event: MessageEvent) => void)[] = [];
  constructor(readonly name: string) {
    FakeChannel.all.push(this);
  }
  postMessage(data: unknown): void {
    FakeChannel.posted.push(data);
    for (const other of FakeChannel.all) {
      if (other !== this && other.name === this.name) {
        for (const handler of other.handlers) handler({ data } as MessageEvent);
      }
    }
  }
  addEventListener(_type: string, handler: (event: MessageEvent) => void): void {
    this.handlers.push(handler);
  }
  removeEventListener(_type: string, handler: (event: MessageEvent) => void): void {
    this.handlers = this.handlers.filter((item) => item !== handler);
  }
  close(): void {
    FakeChannel.all = FakeChannel.all.filter((item) => item !== this);
  }
}

const snapshot: VoiceHudSnapshot = {
  mode: 'realtime',
  active: true,
  task: '帮我打开设置',
  status: '正在执行',
  caption: '好的',
  listening: false,
  stop: 'stop',
  device: 'Windows 前台控制',
  notice: '',
  settings: DEFAULT_VOICE_HUD_SETTINGS,
  bubble: { role: 'user', text: 'hello hello，帮我画出我的手机在哪。' },
  aiInk: [],
};

let remote: FakeChannel;

beforeEach(() => {
  vi.stubGlobal('BroadcastChannel', FakeChannel);
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  mocks.invoke.mockReset().mockResolvedValue(undefined);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 180, height: 32, top: 0, left: 0, right: 180, bottom: 32, x: 0, y: 0, toJSON: () => ({}),
  });
  FakeChannel.all = [];
  FakeChannel.posted = [];
  remote = new FakeChannel(VOICE_HUD_CHANNEL);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  FakeChannel.all = [];
  FakeChannel.posted = [];
});

function sendBubble(bubble: VoiceHudBubble | null): void {
  act(() => {
    remote.postMessage({ kind: 'state', seq: 1, snapshot: { ...snapshot, bubble } } satisfies VoiceHudMessage);
  });
}

describe('实时对话气泡', () => {
  it('气泡可拖动、按内容宽度收缩窗口，并显示用户/助手最新一句', async () => {
    render(<VoiceBubbleOverlay />);
    expect(FakeChannel.posted.some((message) => (message as { kind?: string }).kind === 'request')).toBe(true);
    sendBubble({ role: 'user', text: 'hello hello，帮我画出我的手机在哪。' });
    const root = screen.getByTestId('voice-bubble-root');
    expect(root).toHaveAttribute('data-tauri-drag-region', 'deep');
    expect(root).toHaveClass('pointer-events-auto', 'cursor-move', 'justify-center');
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_bubble_resize', { width: 180 }));
    const bubble = screen.getByTestId('voice-bubble');
    expect(bubble).toHaveAttribute('data-role', 'user');
    expect(bubble).toHaveAttribute('aria-label', '实时对话，我：hello hello，帮我画出我的手机在哪。');
    expect(bubble).toHaveAttribute('title', '我：hello hello，帮我画出我的手机在哪。');
    expect(bubble).toHaveTextContent('hello hello，帮我画出我的手机在哪。');
    expect(bubble).toHaveClass('bg-panel', 'border-line', 'h-8', 'rounded-full');

    sendBubble({ role: 'assistant', text: '已找到你的手机' });
    const reply = screen.getByTestId('voice-bubble');
    expect(reply).toHaveAttribute('data-role', 'assistant');
    expect(reply).toHaveAttribute('title', '助手：已找到你的手机');
    expect(reply).toHaveTextContent('已找到你的手机');
  });

  it('没有对话内容时气泡不渲染，保持透明', () => {
    render(<VoiceBubbleOverlay />);
    sendBubble(null);
    expect(screen.queryByTestId('voice-bubble')).toBeNull();
    expect(screen.queryByTestId('voice-bubble-root')).toBeNull();
  });
});
