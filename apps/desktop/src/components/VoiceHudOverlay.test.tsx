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
  it('半宽单行浮层：紧凑状态徽标 + 输入框占位显示最新字幕，只保留画笔/停止/关闭', () => {
    const view = render(<VoiceHudOverlay />);
    sendState();
    expect(screen.getByTestId('voice-hud')).toHaveClass('max-w-[360px]', 'h-7');
    const status = screen.getByTestId('voice-hud-status');
    expect(status).toHaveTextContent('Windows 前台');
    expect(status).toHaveTextContent('执行中');
    expect(status).toHaveAttribute('aria-label', 'Windows 前台控制 · 正在执行');
    expect(status).toHaveAttribute('title', expect.stringContaining('Windows 前台控制'));
    expect(status).toHaveAttribute('data-tauri-drag-region', 'deep');
    expect(view.container.querySelectorAll('[data-tauri-drag-region]')).toHaveLength(1);

    const input = screen.getByTestId('voice-hud-input');
    expect(input).toHaveAttribute('placeholder', '正在打开设置');
    expect(input).toHaveAttribute('title', '正在打开设置');
    expect(screen.getByTestId('voice-hud-caption')).toHaveTextContent('正在打开设置');
    expect(screen.getByTestId('voice-hud-stop')).toHaveAttribute('aria-label', '停止');
    expect(screen.getByTestId('voice-hud-close')).toHaveAttribute('aria-label', '关闭浮层');
    expect(screen.getByTestId('voice-hud-close')).toHaveAttribute('title', '关闭浮层并结束语音');
    expect(screen.queryByTestId('voice-hud-end')).toBeNull();
    expect(screen.queryByTestId('voice-hud-focus')).toBeNull();
    expect(screen.queryByTestId('voice-hud-send')).toBeNull();
  });

  it('纯聆听时没有可停止的任务就不显示停止按钮；输入后才出现发送箭头', () => {
    render(<VoiceHudOverlay />);
    sendState({ stop: 'none', status: '正在听', listening: true, task: '返回桌面', caption: '' });
    expect(screen.queryByTestId('voice-hud-stop')).toBeNull();
    expect(screen.getByTestId('voice-hud-drawer')).toBeInTheDocument();
    expect(screen.getByTestId('voice-hud-close')).toBeInTheDocument();
    expect(screen.queryByTestId('voice-hud-send')).toBeNull();
    fireEvent.change(screen.getByTestId('voice-hud-input'), { target: { value: '打开设置' } });
    expect(screen.getByTestId('voice-hud-send')).toBeEnabled();
    fireEvent.change(screen.getByTestId('voice-hud-input'), { target: { value: '   ' } });
    expect(screen.queryByTestId('voice-hud-send')).toBeNull();
  });

  it('空闲只有一个输入框；暂停态显示“已暂停/继续”，图标动作按序发出', () => {
    render(<VoiceHudOverlay />);
    sendState({ mode: 'idle', active: false, task: '', status: '待命', caption: '', stop: 'none', device: '' });
    expect(screen.getByTestId('voice-hud-status')).toHaveTextContent('待命');
    expect(screen.getByTestId('voice-hud-input')).toHaveAttribute('placeholder', '输入指令，或直接说话…');
    expect(screen.getByTestId('voice-hud-caption')).toHaveTextContent('等待语音指令');
    expect(screen.queryByTestId('voice-hud-stop')).toBeNull();
    expect(screen.queryByTestId('voice-hud-end')).toBeNull();

    sendState({ active: true, task: '打开设置', status: '已暂停', caption: '已打开设置', stop: 'resume', device: 'macOS 前台控制' });
    expect(screen.getByTestId('voice-hud-status')).toHaveTextContent('macOS 前台');
    expect(screen.getByTestId('voice-hud-status')).toHaveTextContent('已暂停');
    expect(screen.getByTestId('voice-hud-input')).toHaveAttribute('placeholder', '已打开设置');
    expect(screen.getByTestId('voice-hud-stop')).toHaveAttribute('aria-label', '继续');

    FakeChannel.posted = [];
    fireEvent.click(screen.getByTestId('voice-hud-stop'));
    fireEvent.click(screen.getByTestId('voice-hud-close'));
    expect(actions()).toEqual([
      { type: 'stop' },
      { type: 'close' },
    ]);
    const ids = FakeChannel.posted
      .filter((item): item is Extract<VoiceHudMessage, { kind: 'action' }> => (item as { kind?: string }).kind === 'action')
      .map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('关闭对话气泡后最新对话回退到输入框；打开气泡时输入框仍显示字幕/任务', () => {
    render(<VoiceHudOverlay />);
    const input = screen.getByTestId('voice-hud-input');
    sendState({
      task: '打开设置', caption: '好的', status: '正在听', stop: 'none', listening: true,
      bubble: { role: 'user', text: '帮我打开设置' },
      settings: { ...DEFAULT_VOICE_HUD_SETTINGS, bubbleEnabled: false },
    });
    expect(input).toHaveAttribute('placeholder', '帮我打开设置');
    expect(screen.getByTestId('voice-hud-caption')).toHaveTextContent('帮我打开设置');

    sendState({
      bubble: { role: 'assistant', text: '已找到设置' },
      settings: { ...DEFAULT_VOICE_HUD_SETTINGS, bubbleEnabled: false },
    });
    expect(input).toHaveAttribute('placeholder', '已找到设置');

    sendState({
      task: '打开设置', caption: '好的', status: '正在听', stop: 'none', listening: true,
      bubble: { role: 'user', text: '帮我打开设置' },
      settings: { ...DEFAULT_VOICE_HUD_SETTINGS, bubbleEnabled: true },
    });
    expect(input).toHaveAttribute('placeholder', '好的');
  });

  it('听写/Agent 模式下气泡关闭时，不在浮层输入框重复显示对话', () => {
    render(<VoiceHudOverlay />);
    sendState({
      mode: 'agent', active: true, task: '后台任务', caption: '后台回复', status: '正在执行', stop: 'stop',
      bubble: { role: 'user', text: '听写的话' },
      settings: { ...DEFAULT_VOICE_HUD_SETTINGS, bubbleEnabled: false },
    });
    expect(screen.getByTestId('voice-hud-input')).toHaveAttribute('placeholder', '后台回复');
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
    expect(screen.queryByTestId('voice-hud-send')).toBeNull();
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
    expect(screen.getByTestId('voice-hud-ink-drawer')).toHaveClass('max-w-[360px]', 'h-[80px]');
    expect(screen.getByTestId('voice-hud-draw-toggle')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('voice-hud-tool-marker')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('voice-hud-color-blue')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('voice-hud-clear-ink')).toBeEnabled();
    expect(screen.getByTestId('voice-hud-bubble-toggle')).toHaveAttribute('aria-checked', 'true');

    FakeChannel.posted = [];
    fireEvent.click(screen.getByTestId('voice-hud-draw-toggle'));
    fireEvent.click(screen.getByTestId('voice-hud-tool-pen'));
    fireEvent.click(screen.getByTestId('voice-hud-color-green'));
    fireEvent.click(screen.getByTestId('voice-hud-captions-toggle'));
    fireEvent.click(screen.getByTestId('voice-hud-bubble-toggle'));
    fireEvent.click(screen.getByTestId('voice-hud-clear-ink'));
    expect(actions()).toEqual([
      { type: 'toggle-draw' },
      { type: 'set-ink-tool', tool: 'pen' },
      { type: 'set-ink-color', color: 'green' },
      { type: 'toggle-captions' },
      { type: 'toggle-bubble' },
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
