import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { VoiceHudOverlay } from '@/components/VoiceHudOverlay';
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

const base: VoiceHudSnapshot = {
  mode: 'realtime',
  active: true,
  task: '打开设置',
  status: '正在执行',
  caption: '正在打开设置',
  listening: false,
  stop: 'stop',
  canEnd: true,
  device: 'Windows 前台控制',
  notice: '',
  bubble: null,
  aiInk: [],
  settings: DEFAULT_VOICE_HUD_SETTINGS,
};

function message(overrides: Partial<VoiceHudSnapshot> = {}): VoiceHudMessage {
  return { kind: 'state', seq: 1, snapshot: { ...base, ...overrides } };
}

let remote: FakeChannel;

beforeEach(() => {
  vi.stubGlobal('BroadcastChannel', FakeChannel);
  FakeChannel.all = [];
  FakeChannel.posted = [];
  remote = new FakeChannel(VOICE_HUD_CHANNEL);
});

afterEach(() => {
  vi.unstubAllGlobals();
  FakeChannel.all = [];
  FakeChannel.posted = [];
});

function sendState(overrides: Partial<VoiceHudSnapshot> = {}): void {
  act(() => remote.postMessage(message(overrides)));
}

function actions(): Extract<VoiceHudMessage, { kind: 'action' }>['action'][] {
  return FakeChannel.posted
    .filter((item): item is Extract<VoiceHudMessage, { kind: 'action' }> => (item as { kind?: string }).kind === 'action')
    .map((item) => item.action);
}

describe('语音画面浮层', () => {
  it('单行浮层：状态徽标 + 输入框占位显示最新字幕，并带拖动区', () => {
    const view = render(<VoiceHudOverlay />);
    sendState();
    const status = screen.getByTestId('voice-hud-status');
    expect(status).toHaveTextContent('Windows 前台控制');
    expect(status).toHaveTextContent('执行中');
    expect(status).toHaveAttribute('data-tauri-drag-region', 'deep');
    expect(view.container.querySelectorAll('[data-tauri-drag-region]')).toHaveLength(1);

    const input = screen.getByTestId('voice-hud-input');
    expect(input).toHaveAttribute('placeholder', '正在打开设置');
    expect(input).toHaveAttribute('title', '正在打开设置');
    expect(screen.getByTestId('voice-hud-caption')).toHaveTextContent('正在打开设置');
    expect(screen.getByTestId('voice-hud-stop')).toHaveAttribute('aria-label', '停止');
    expect(screen.getByTestId('voice-hud-end')).toHaveAttribute('aria-label', '结束会话');
    expect(screen.getByTestId('voice-hud-focus')).toHaveAttribute('aria-label', '打开主窗口');
    expect(screen.getByTestId('voice-hud-close')).toHaveAttribute('aria-label', '隐藏浮层');
    expect(screen.getByTestId('voice-hud-send')).toBeDisabled();
  });

  it('空闲只有一个输入框；暂停态显示“已暂停/继续”，图标动作按序发出', () => {
    render(<VoiceHudOverlay />);
    sendState({ mode: 'idle', active: false, task: '', status: '待命', caption: '', stop: 'none', canEnd: false, device: '' });
    expect(screen.getByTestId('voice-hud-status')).toHaveTextContent('待命');
    expect(screen.getByTestId('voice-hud-input')).toHaveAttribute('placeholder', '输入指令，或直接说话…');
    expect(screen.getByTestId('voice-hud-caption')).toHaveTextContent('等待语音指令');
    expect(screen.queryByTestId('voice-hud-stop')).toBeNull();
    expect(screen.queryByTestId('voice-hud-end')).toBeNull();

    sendState({ active: true, task: '打开设置', status: '已暂停', caption: '已打开设置', stop: 'resume', canEnd: true, device: 'macOS 前台控制' });
    expect(screen.getByTestId('voice-hud-status')).toHaveTextContent('macOS 前台控制');
    expect(screen.getByTestId('voice-hud-status')).toHaveTextContent('已暂停');
    expect(screen.getByTestId('voice-hud-input')).toHaveAttribute('placeholder', '已打开设置');
    expect(screen.getByTestId('voice-hud-stop')).toHaveAttribute('aria-label', '继续');

    FakeChannel.posted = [];
    fireEvent.click(screen.getByTestId('voice-hud-stop'));
    fireEvent.click(screen.getByTestId('voice-hud-end'));
    fireEvent.click(screen.getByTestId('voice-hud-close'));
    fireEvent.click(screen.getByTestId('voice-hud-focus'));
    expect(actions()).toEqual([
      { type: 'stop' },
      { type: 'end' },
      { type: 'close' },
      { type: 'focus' },
    ]);
    const ids = FakeChannel.posted
      .filter((item): item is Extract<VoiceHudMessage, { kind: 'action' }> => (item as { kind?: string }).kind === 'action')
      .map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('Esc 关闭浮层；抽屉打开时 Esc 先收起抽屉', () => {
    render(<VoiceHudOverlay />);
    sendState();
    FakeChannel.posted = [];
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(actions()).toEqual([{ type: 'close' }]);

    FakeChannel.posted = [];
    sendState({ settings: { ...DEFAULT_VOICE_HUD_SETTINGS, drawerOpen: true } });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(actions()).toEqual([{ type: 'toggle-drawer' }]);
  });

  it('Enter 提交后清空草稿；失败 ack 显示在占位与状态徽标中', () => {
    render(<VoiceHudOverlay />);
    sendState();
    FakeChannel.posted = [];
    const input = screen.getByTestId('voice-hud-input');
    fireEvent.change(input, { target: { value: ' 把音量调大 ' } });
    expect(screen.getByTestId('voice-hud-send')).toBeEnabled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input).toHaveValue('');
    const action = FakeChannel.posted.find((item) => (item as { kind?: string }).kind === 'action') as Extract<VoiceHudMessage, { kind: 'action' }>;
    expect(action.action).toEqual({ type: 'submit', text: '把音量调大' });

    act(() => remote.postMessage({ kind: 'ack', id: action.id, ok: false, message: '请先连接设备' }));
    expect(input).toHaveAttribute('placeholder', '请先连接设备');
    expect(input).toHaveClass('placeholder:text-failed');
    expect(screen.getByTestId('voice-hud-caption')).toHaveTextContent('请先连接设备');
    expect(screen.getByTestId('voice-hud-caption')).toHaveClass('text-failed');
    expect(screen.getByTestId('voice-hud-status')).toHaveTextContent('出错');
  });

  it('画笔按钮打开抽屉；抽屉内开关画笔、工具、颜色、字幕与清空', () => {
    render(<VoiceHudOverlay />);
    sendState();
    FakeChannel.posted = [];
    fireEvent.click(screen.getByTestId('voice-hud-drawer'));
    expect(actions()).toContainEqual({ type: 'toggle-drawer' });

    sendState({
      settings: { ...DEFAULT_VOICE_HUD_SETTINGS, drawerOpen: true, inkEnabled: true, inkTool: 'marker', inkColor: 'blue', hasInk: true },
    });
    expect(screen.getByTestId('voice-hud-ink-drawer')).toBeInTheDocument();
    expect(screen.getByTestId('voice-hud-draw-toggle')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('voice-hud-tool-marker')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('voice-hud-color-blue')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('voice-hud-clear-ink')).toBeEnabled();

    FakeChannel.posted = [];
    fireEvent.click(screen.getByTestId('voice-hud-draw-toggle'));
    fireEvent.click(screen.getByTestId('voice-hud-tool-pen'));
    fireEvent.click(screen.getByTestId('voice-hud-color-green'));
    fireEvent.click(screen.getByTestId('voice-hud-captions-toggle'));
    fireEvent.click(screen.getByTestId('voice-hud-clear-ink'));
    expect(actions()).toEqual([
      { type: 'toggle-draw' },
      { type: 'set-ink-tool', tool: 'pen' },
      { type: 'set-ink-color', color: 'green' },
      { type: 'toggle-captions' },
      { type: 'clear-ink' },
    ]);
  });

  it('嵌入全屏画布时不提供窗口拖动区；抽屉在无墨迹时禁用清空', () => {
    const view = render(<VoiceHudOverlay draggable={false} />);
    sendState({
      settings: { ...DEFAULT_VOICE_HUD_SETTINGS, drawerOpen: true, inkEnabled: true, hasInk: false },
    });
    expect(view.container.querySelector('[data-tauri-drag-region]')).toBeNull();
    expect(screen.getByTestId('voice-hud-clear-ink')).toBeDisabled();
  });

  it('IME 组合输入和 Shift+Enter 不会提前提交', () => {
    render(<VoiceHudOverlay />);
    sendState();
    FakeChannel.posted = [];
    const input = screen.getByTestId('voice-hud-input');
    fireEvent.change(input, { target: { value: '回' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(actions()).toHaveLength(0);
    expect(input).toHaveValue('回');
  });
});
