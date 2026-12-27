import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(() => Promise.resolve(undefined)),
  dispatch: vi.fn<(text: string) => boolean>(() => true),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@/lib/ai/automation-input', () => ({ dispatchAutomationInput: mocks.dispatch }));

import { useChatStore } from '@/stores/chat.store';
import { useDeviceStore } from '@/stores/device.store';
import { useDualBrainStore } from '@/stores/dualBrain.store';
import { useHttpAutomationStore } from '@/stores/httpAutomation.store';
import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { useVoiceHudStore } from '@/stores/voiceHud.store';
import { useVoiceStore } from '@/stores/voice.store';
import { VOICE_HUD_CHANNEL } from '@/lib/voice/hud-state';

import { handleVoiceHudAction, startVoiceHudBridge } from './voice-hud-bridge';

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

const submitTask = vi.fn();
const cancel = vi.fn();

function resetStores(): void {
  submitTask.mockReset().mockReturnValue({
    status: 'running',
    taskId: 'task-1',
    completion: Promise.resolve({ status: 'completed', text: '' }),
  });
  cancel.mockReset();
  useDualBrainStore.setState({ enabled: true, sessionId: null });
  useLiveVideoStore.setState({
    active: false, phase: 'idle', activity: null, feedback: null, error: null,
    userText: '', assistantText: '', transcript: [],
    interrupt: vi.fn(), stop: vi.fn(() => Promise.resolve()),
  } as never);
  useHttpAutomationStore.setState({
    active: false, phase: 'listening', activity: null, feedback: null, liveText: '', listening: false, transcript: [],
    pause: vi.fn(), resume: vi.fn(() => Promise.resolve()), stop: vi.fn(() => Promise.resolve()),
  } as never);
  useChatStore.setState({
    busy: false, subtask: null, messages: [], tasks: { active: null, queue: [], paused: false },
    submitTask: submitTask as never, cancel,
  } as never);
  useVoiceStore.setState({
    recording: false, transcribing: false, continuous: false, liveText: '',
    cancelRecording: vi.fn(),
  } as never);
  useVoiceHudStore.setState({ visible: false });
  useDeviceStore.setState({
    activeId: 'windows:1',
    devices: [{ id: 'windows:1', name: 'Game', uri: 'Windows:///?hwnd=1&post=global', kind: 'windows', status: 'connected', resolution: [1280, 720], fps: 20, windowed: true, capabilities: { multiTouch: false, maxTouchPoints: 0 } }],
  } as never);
}

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal('BroadcastChannel', FakeChannel);
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  FakeChannel.all = [];
  FakeChannel.posted = [];
  mocks.invoke.mockReset().mockResolvedValue(undefined);
  mocks.dispatch.mockReset().mockReturnValue(true);
  resetStores();
});

afterEach(() => {
  vi.unstubAllGlobals();
  FakeChannel.all = [];
  FakeChannel.posted = [];
});

describe('语音浮层动作', () => {
  it('直控模式提交走 automation 输入；空文本被拒绝', async () => {
    expect(await handleVoiceHudAction({ type: 'submit', text: '  ' })).toEqual({ ok: false, message: '请输入指令' });
    expect(await handleVoiceHudAction({ type: 'submit', text: ' 打开设置 ' })).toEqual({ ok: true });
    expect(mocks.dispatch).toHaveBeenCalledWith('打开设置');
    expect(submitTask).not.toHaveBeenCalled();
  });

  it('Agent 模式提交进入任务队列，并回传拒绝原因', async () => {
    useDualBrainStore.setState({ enabled: false });
    expect(await handleVoiceHudAction({ type: 'submit', text: '打开设置' })).toEqual({ ok: true });
    expect(mocks.dispatch).not.toHaveBeenCalled();
    expect(submitTask).toHaveBeenCalledWith({ text: '打开设置' }, 'queue');

    submitTask.mockReturnValueOnce({ status: 'rejected', message: '队列已满' });
    expect(await handleVoiceHudAction({ type: 'submit', text: '再来一次' })).toEqual({ ok: false, message: '队列已满' });
  });

  it('停止动作按当前会话类型选择暂停/打断/取消', async () => {
    const pause = vi.fn();
    const resume = vi.fn(() => Promise.resolve());
    useHttpAutomationStore.setState({ active: true, phase: 'listening', pause, resume } as never);
    await handleVoiceHudAction({ type: 'stop' });
    expect(pause).toHaveBeenCalledOnce();

    useHttpAutomationStore.setState({ phase: 'paused' } as never);
    await handleVoiceHudAction({ type: 'stop' });
    expect(resume).toHaveBeenCalledOnce();

    useHttpAutomationStore.setState({ active: false, phase: 'idle' } as never);
    const interrupt = vi.fn();
    useLiveVideoStore.setState({ active: true, interrupt } as never);
    await handleVoiceHudAction({ type: 'stop' });
    expect(interrupt).toHaveBeenCalledOnce();

    useLiveVideoStore.setState({ active: false } as never);
    useChatStore.setState({ busy: true, cancel } as never);
    await handleVoiceHudAction({ type: 'stop' });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('结束动作结束 HTTP 或实时语音会话；主窗口和隐藏走对应原生命令', async () => {
    const httpStop = vi.fn(() => Promise.resolve());
    useHttpAutomationStore.setState({ active: true, stop: httpStop } as never);
    expect(await handleVoiceHudAction({ type: 'end' })).toEqual({ ok: true });
    expect(httpStop).toHaveBeenCalledOnce();

    useHttpAutomationStore.setState({ active: false } as never);
    const liveStop = vi.fn(() => Promise.resolve());
    useLiveVideoStore.setState({ active: true, stop: liveStop } as never);
    expect(await handleVoiceHudAction({ type: 'end' })).toEqual({ ok: true });
    expect(liveStop).toHaveBeenCalledOnce();

    expect(await handleVoiceHudAction({ type: 'focus' })).toEqual({ ok: true });
    expect(mocks.invoke).toHaveBeenCalledWith('focus_main_window');

    useVoiceHudStore.setState({ visible: true });
    expect(await handleVoiceHudAction({ type: 'close' })).toEqual({ ok: true });
    expect(mocks.invoke).toHaveBeenCalledWith('voice_hud_close');
    expect(useVoiceHudStore.getState().visible).toBe(false);
  });
});

describe('语音浮层主窗口桥', () => {
  it('浮层请求时发布当前快照，store 变化继续推送，动作有 ack', async () => {
    const stop = startVoiceHudBridge();
    try {
      const overlay = new FakeChannel(VOICE_HUD_CHANNEL);
      FakeChannel.posted = [];
      overlay.postMessage({ kind: 'request' });
      expect(FakeChannel.posted.some((message) => (message as { kind?: string }).kind === 'state')).toBe(true);

      FakeChannel.posted = [];
      useLiveVideoStore.setState({
        active: true, phase: 'speaking', activity: null, feedback: null, error: null,
        userText: '打开设置', assistantText: '好的', transcript: [{ id: 'u1', role: 'user', text: '打开设置', final: true }, { id: 'a1', role: 'assistant', text: '好的', final: false }],
      } as never);
      const state = FakeChannel.posted.find((message) => (message as { kind?: string }).kind === 'state') as { snapshot: { mode: string; task: string; caption: string } };
      expect(state.snapshot).toMatchObject({ mode: 'realtime', task: '打开设置', caption: '好的' });

      FakeChannel.posted = [];
      overlay.postMessage({ kind: 'action', id: 'action-1', action: { type: 'stop' } });
      await vi.waitFor(() => {
        expect(FakeChannel.posted).toContainEqual({ kind: 'ack', id: 'action-1', ok: true });
      });
    } finally {
      stop();
    }
  });

  it('持久化为显示时桥接启动会打开原生浮层', async () => {
    useVoiceHudStore.setState({ visible: true });
    const stop = startVoiceHudBridge();
    try {
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_hud_open'));
    } finally {
      stop();
    }
  });

  it('浮层关闭动作隐藏窗口并把可见偏好写回 false', async () => {
    useVoiceHudStore.setState({ visible: true });
    const stop = startVoiceHudBridge();
    try {
      const overlay = new FakeChannel(VOICE_HUD_CHANNEL);
      FakeChannel.posted = [];
      overlay.postMessage({ kind: 'action', id: 'close-1', action: { type: 'close' } });
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_hud_close'));
      await vi.waitFor(() => expect(useVoiceHudStore.getState().visible).toBe(false));
      await vi.waitFor(() => expect(FakeChannel.posted).toContainEqual({ kind: 'ack', id: 'close-1', ok: true }));
    } finally {
      stop();
    }
  });
});
