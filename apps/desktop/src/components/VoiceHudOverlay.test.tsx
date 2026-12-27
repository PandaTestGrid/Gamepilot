import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { VoiceHudOverlay } from '@/components/VoiceHudOverlay';
import { VOICE_HUD_CHANNEL, type VoiceHudMessage, type VoiceHudSnapshot } from '@/lib/voice/hud-state';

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

describe('语音画面浮层', () => {
  it('展示当前任务、状态、前台徽标、字幕和可拖拽标题区', () => {
    const view = render(<VoiceHudOverlay />);
    sendState();
    expect(screen.getByTestId('voice-hud-task')).toHaveTextContent('打开设置');
    expect(screen.getByTestId('voice-hud-status')).toHaveTextContent('正在执行');
    expect(screen.getByText('Windows 前台控制')).toBeInTheDocument();
    expect(screen.getByTestId('voice-hud-caption')).toHaveTextContent('正在打开设置');
    expect(screen.getByTestId('voice-hud-stop')).toHaveTextContent('停止');
    expect(screen.getByTestId('voice-hud-end')).toBeInTheDocument();
    expect(view.container.querySelector('[data-tauri-drag-region]')).not.toBeNull();
  });

  it('空闲时显示待命，并按需提供继续/停止与隐藏动作', () => {
    render(<VoiceHudOverlay />);
    sendState({ active: false, task: '', status: '待命', caption: '', stop: 'none', canEnd: false, device: '' });
    expect(screen.getByTestId('voice-hud-task')).toHaveTextContent('语音待命');
    expect(screen.getByTestId('voice-hud-caption')).toHaveTextContent('等待语音指令');
    expect(screen.queryByTestId('voice-hud-stop')).toBeNull();
    expect(screen.queryByTestId('voice-hud-end')).toBeNull();

    sendState({ active: true, task: '打开设置', status: '已暂停', stop: 'resume', canEnd: true });
    expect(screen.getByTestId('voice-hud-stop')).toHaveTextContent('继续');

    FakeChannel.posted = [];
    fireEvent.click(screen.getByTestId('voice-hud-stop'));
    fireEvent.click(screen.getByTestId('voice-hud-end'));
    fireEvent.click(screen.getByTestId('voice-hud-close'));
    fireEvent.click(screen.getByTestId('voice-hud-focus'));
    const actions = FakeChannel.posted
      .filter((item): item is Extract<VoiceHudMessage, { kind: 'action' }> => (item as { kind?: string }).kind === 'action')
      .map((item) => item.action.type);
    expect(actions).toEqual(['stop', 'end', 'close', 'focus']);
  });

  it('输入指令后清空草稿并发送 submit；失败 ack 显示错误', () => {
    render(<VoiceHudOverlay />);
    sendState();
    FakeChannel.posted = [];
    const input = screen.getByTestId('voice-hud-input');
    fireEvent.change(input, { target: { value: ' 把音量调大 ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input).toHaveValue('');
    const action = FakeChannel.posted.find((item) => (item as { kind?: string }).kind === 'action') as Extract<VoiceHudMessage, { kind: 'action' }>;
    expect(action.action).toEqual({ type: 'submit', text: '把音量调大' });

    act(() => remote.postMessage({ kind: 'ack', id: action.id, ok: false, message: '请先连接设备' }));
    expect(screen.getByTestId('voice-hud-caption')).toHaveTextContent('请先连接设备');
    expect(screen.getByTestId('voice-hud-caption')).toHaveClass('text-failed');
  });

  it('IME 组合输入和 Shift+Enter 不会提前提交', () => {
    render(<VoiceHudOverlay />);
    sendState();
    FakeChannel.posted = [];
    const input = screen.getByTestId('voice-hud-input');
    fireEvent.change(input, { target: { value: '回' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(FakeChannel.posted.some((item) => (item as { kind?: string }).kind === 'action')).toBe(false);
    expect(input).toHaveValue('回');
  });
});
