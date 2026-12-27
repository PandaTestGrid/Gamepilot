import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { VoiceInkOverlay } from '@/components/VoiceInkOverlay';
import {
  DEFAULT_VOICE_HUD_SETTINGS,
  VOICE_HUD_CHANNEL,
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
  task: '打开设置',
  status: '正在执行',
  caption: '好的',
  listening: false,
  stop: 'stop',
  device: 'Windows 前台控制',
  notice: '',
  bubble: null,
  aiInk: [],
  settings: { ...DEFAULT_VOICE_HUD_SETTINGS, drawerOpen: true, inkEnabled: true, hasInk: false },
};

function fakeContext(): CanvasRenderingContext2D {
  return {
    strokeStyle: '',
    fillStyle: '',
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'round',
    lineJoin: 'round',
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
  } as unknown as CanvasRenderingContext2D;
}

let remote: FakeChannel;

beforeEach(() => {
  vi.stubGlobal('BroadcastChannel', FakeChannel);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeContext());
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

function sendState(overrides: Partial<VoiceHudSnapshot> = {}): void {
  act(() => remote.postMessage({ kind: 'state', seq: 1, snapshot: { ...snapshot, ...overrides } } satisfies VoiceHudMessage));
}

describe('屏幕画笔层', () => {
  it('全屏画布上嵌入紧凑浮层与画笔抽屉', () => {
    render(<VoiceInkOverlay />);
    sendState();
    // The embedded HUD mounts after the ink layer receives its first state; republish as a bridge would answer its request.
    sendState();
    expect(screen.getByTestId('voice-ink-canvas')).toBeInTheDocument();
    expect(screen.getByTestId('voice-hud')).toBeInTheDocument();
    expect(screen.getByTestId('voice-hud-ink-drawer')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '打开主窗口' })).toBeNull();
    expect(screen.getByTestId('voice-hud-close')).toBeInTheDocument();
    expect(screen.getByTestId('voice-hud-status')).not.toHaveAttribute('data-tauri-drag-region');
  });

  it('画布窗口始终带浮层与关闭入口；Esc 退出画画模式', () => {
    render(<VoiceInkOverlay />);
    sendState();
    sendState();
    expect(screen.getByTestId('voice-hud-close')).toBeInTheDocument();
    FakeChannel.posted = [];
    fireEvent.keyDown(window, { key: 'Escape' });
    const actions = FakeChannel.posted
      .filter((item): item is Extract<VoiceHudMessage, { kind: 'action' }> => (item as { kind?: string }).kind === 'action')
      .map((item) => item.action);
    expect(actions).toEqual([{ type: 'toggle-draw' }]);
  });

  it('按住拖动落笔后上报有墨迹；关闭画画状态时不落笔', () => {
    render(<VoiceInkOverlay />);
    sendState();
    FakeChannel.posted = [];
    const canvas = screen.getByTestId('voice-ink-canvas');
    fireEvent.pointerDown(canvas, { button: 0, clientX: 120, clientY: 160, pointerId: 1 });
    fireEvent.pointerMove(canvas, { button: 0, clientX: 180, clientY: 200, pointerId: 1 });
    fireEvent.pointerUp(canvas, { button: 0, clientX: 180, clientY: 200, pointerId: 1 });
    expect(FakeChannel.posted).toContainEqual({ kind: 'ink-has', hasInk: true });

    FakeChannel.posted = [];
    sendState({ settings: { ...DEFAULT_VOICE_HUD_SETTINGS, drawerOpen: false, inkEnabled: false, hasInk: true } });
    fireEvent.pointerDown(canvas, { button: 0, clientX: 300, clientY: 300, pointerId: 2 });
    fireEvent.pointerUp(canvas, { button: 0, clientX: 300, clientY: 300, pointerId: 2 });
    expect(FakeChannel.posted.some((message) => (message as { kind?: string }).kind === 'ink-has' && (message as { hasInk?: boolean }).hasInk === true)).toBe(false);
  });
});
