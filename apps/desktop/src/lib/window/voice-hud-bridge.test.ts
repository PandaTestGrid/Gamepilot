import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(() => Promise.resolve(undefined)),
  dispatch: vi.fn<(text: string) => boolean>(() => true),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@/lib/ai/automation-input', () => ({ dispatchAutomationInput: mocks.dispatch }));

import { useAiInkStore } from '@/stores/aiInk.store';
import { useChatStore } from '@/stores/chat.store';
import { useDeviceStore } from '@/stores/device.store';
import { useDualBrainStore } from '@/stores/dualBrain.store';
import { useHttpAutomationStore } from '@/stores/httpAutomation.store';
import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { useVoiceHudStore } from '@/stores/voiceHud.store';
import { useVoiceStore } from '@/stores/voice.store';
import { buildAiInkMarks } from '@/lib/voice/ai-ink';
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
    dictationText: '', lastDictation: '', cancelRecording: vi.fn(),
  } as never);
  useVoiceHudStore.setState({
    visible: false, captions: true, bubbleEnabled: true, drawerOpen: false, inkEnabled: false,
    inkTool: 'pen', inkColor: 'red', hasInk: false,
  });
  useAiInkStore.getState().clear();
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

  it('画笔设置、字幕开关与清空动作更新主窗口偏好并广播清空', async () => {
    const send = vi.fn();
    await handleVoiceHudAction({ type: 'toggle-drawer' }, send);
    expect(useVoiceHudStore.getState().drawerOpen).toBe(true);
    await handleVoiceHudAction({ type: 'toggle-draw' }, send);
    expect(useVoiceHudStore.getState().inkEnabled).toBe(true);
    await handleVoiceHudAction({ type: 'set-ink-tool', tool: 'marker' }, send);
    expect(useVoiceHudStore.getState().inkTool).toBe('marker');
    await handleVoiceHudAction({ type: 'set-ink-color', color: 'blue' }, send);
    expect(useVoiceHudStore.getState().inkColor).toBe('blue');
    expect(await handleVoiceHudAction({ type: 'set-ink-tool', tool: 'pen' as never })).toEqual({ ok: true });
    expect(await handleVoiceHudAction({ type: 'set-ink-tool', tool: 'crayon' as never })).toEqual({ ok: false, message: '未知画笔工具' });
    expect(await handleVoiceHudAction({ type: 'set-ink-color', color: 'pink' })).toEqual({ ok: false, message: '未知画笔颜色' });
    await handleVoiceHudAction({ type: 'toggle-captions' }, send);
    expect(useVoiceHudStore.getState().captions).toBe(false);

    useVoiceHudStore.setState({ hasInk: true });
    await handleVoiceHudAction({ type: 'clear-ink' }, send);
    expect(send).toHaveBeenCalledWith({ kind: 'ink-clear' });
    expect(useVoiceHudStore.getState().hasInk).toBe(false);
  });

  it('关闭浮层会清空画笔状态、结束直连语音会话并取消录音', async () => {
    const send = vi.fn();
    const httpStop = vi.fn(() => Promise.resolve());
    const liveStop = vi.fn(() => Promise.resolve());
    const cancelRecording = vi.fn();
    useVoiceStore.setState({ recording: true, cancelRecording } as never);
    useHttpAutomationStore.setState({ active: true, stop: httpStop } as never);
    useLiveVideoStore.setState({ active: true, stop: liveStop } as never);
    useVoiceHudStore.setState({ visible: true, drawerOpen: true, inkEnabled: true, hasInk: true });
    expect(await handleVoiceHudAction({ type: 'close' }, send)).toEqual({ ok: true });
    expect(send).toHaveBeenCalledWith({ kind: 'ink-clear' });
    expect(useVoiceHudStore.getState()).toMatchObject({
      visible: false, drawerOpen: false, inkEnabled: false, hasInk: false,
    });
    expect(httpStop).toHaveBeenCalledOnce();
    expect(liveStop).toHaveBeenCalledOnce();
    expect(cancelRecording).toHaveBeenCalledOnce();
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
      await vi.waitFor(() => {
        const state = FakeChannel.posted.find((message) => (message as { kind?: string }).kind === 'state') as { snapshot?: { mode: string; task: string; caption: string; settings: { captions: boolean } } } | undefined;
        expect(state?.snapshot).toMatchObject({ mode: 'realtime', task: '打开设置', caption: '好的' });
        expect(state?.snapshot?.settings.captions).toBe(true);
      });

      FakeChannel.posted = [];
      overlay.postMessage({ kind: 'action', id: 'action-1', action: { type: 'stop' } });
      await vi.waitFor(() => {
        expect(FakeChannel.posted).toContainEqual({ kind: 'ack', id: 'action-1', ok: true });
      });
    } finally {
      stop();
    }
  });

  it('打开浮层后按画笔开关在 HUD 与全屏画布之间切换，退出画画即隐藏画布并保留墨迹', async () => {
    const stop = startVoiceHudBridge();
    try {
      const overlay = new FakeChannel(VOICE_HUD_CHANNEL);
      useVoiceHudStore.getState().setVisible(true);
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_hud_open', { drawer: false }));
      mocks.invoke.mockClear();

      overlay.postMessage({ kind: 'action', id: 'drawer-1', action: { type: 'toggle-drawer' } });
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_hud_open', { drawer: true }));
      await vi.waitFor(() => expect(FakeChannel.posted).toContainEqual({ kind: 'ack', id: 'drawer-1', ok: true }));
      mocks.invoke.mockClear();

      overlay.postMessage({ kind: 'action', id: 'draw-1', action: { type: 'toggle-draw' } });
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_ink_show', { drawing: true }));
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_hud_close'));
      await vi.waitFor(() => expect(FakeChannel.posted).toContainEqual({ kind: 'ack', id: 'draw-1', ok: true }));
      mocks.invoke.mockClear();

      overlay.postMessage({ kind: 'ink-has', hasInk: true });
      await vi.waitFor(() => expect(useVoiceHudStore.getState().hasInk).toBe(true));
      await vi.waitFor(() => {
        const latest = [...FakeChannel.posted].reverse().find((message) => (message as { kind?: string }).kind === 'state') as { snapshot: { settings: { hasInk: boolean; inkEnabled: boolean } } };
        expect(latest.snapshot.settings).toMatchObject({ hasInk: true, inkEnabled: true });
      });
      mocks.invoke.mockClear();

      overlay.postMessage({ kind: 'action', id: 'draw-2', action: { type: 'toggle-draw' } });
      // Leaving drawing hides the full-screen layer entirely; ink stays in memory and can be cleared from the bar.
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_ink_hide'));
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_hud_open', { drawer: true }));
      await vi.waitFor(() => expect(FakeChannel.posted).toContainEqual({ kind: 'ack', id: 'draw-2', ok: true }));
      expect(useVoiceHudStore.getState()).toMatchObject({ inkEnabled: false, hasInk: true });
      mocks.invoke.mockClear();

      overlay.postMessage({ kind: 'action', id: 'clear-1', action: { type: 'clear-ink' } });
      await vi.waitFor(() => expect(useVoiceHudStore.getState().hasInk).toBe(false));
      expect(FakeChannel.posted).toContainEqual({ kind: 'ink-clear' });
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(mocks.invoke).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });

  it('实时对话气泡随对话出现/消失，不重置浮层位置，并在隐藏浮层时一并隐藏', async () => {
    const stop = startVoiceHudBridge();
    try {
      const overlay = new FakeChannel(VOICE_HUD_CHANNEL);
      useVoiceHudStore.getState().setVisible(true);
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_hud_open', { drawer: false }));
      mocks.invoke.mockClear();

      useLiveVideoStore.setState({
        active: true, phase: 'listening', activity: null, feedback: null, error: null,
        userText: '帮我打开设置', assistantText: '',
        transcript: [{ id: 'u1', role: 'user', text: '帮我打开设置', final: true }],
      } as never);
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_bubble_show'));
      expect(mocks.invoke).not.toHaveBeenCalledWith('voice_hud_open', { drawer: false });
      await vi.waitFor(() => {
        const latest = [...FakeChannel.posted].reverse().find((message) => (message as { kind?: string }).kind === 'state') as { snapshot: { bubble: { role: string; text: string } | null } };
        expect(latest.snapshot.bubble).toEqual({ role: 'user', text: '帮我打开设置' });
      });

      useLiveVideoStore.setState({
        phase: 'speaking', assistantText: '好的',
        transcript: [
          { id: 'u1', role: 'user', text: '帮我打开设置', final: true },
          { id: 'a1', role: 'assistant', text: '好的', final: false },
        ],
      } as never);
      await vi.waitFor(() => {
        const latest = [...FakeChannel.posted].reverse().find((message) => (message as { kind?: string }).kind === 'state') as { snapshot: { bubble: { role: string; text: string } | null } };
        expect(latest.snapshot.bubble).toEqual({ role: 'assistant', text: '好的' });
      });
      mocks.invoke.mockClear();

      overlay.postMessage({ kind: 'action', id: 'bubble-close', action: { type: 'close' } });
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_bubble_hide'));
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_hud_close'));
      await vi.waitFor(() => expect(FakeChannel.posted).toContainEqual({ kind: 'ack', id: 'bubble-close', ok: true }));
    } finally {
      stop();
    }
  });

  it('对话气泡在最新一句稳定后自动隐藏，新一句会重新出现', async () => {
    const stop = startVoiceHudBridge({ bubbleTtlMs: { user: 30, assistant: 30 } });
    try {
      useVoiceHudStore.setState({ visible: true });
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_hud_open', { drawer: false }));
      mocks.invoke.mockClear();

      useLiveVideoStore.setState({
        active: true, phase: 'listening', activity: null, feedback: null, error: null,
        userText: '第一句', assistantText: '',
        transcript: [{ id: 'u1', role: 'user', text: '第一句', final: true }],
      } as never);
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_bubble_show'));
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_bubble_hide'), { timeout: 1500 });
      await vi.waitFor(() => {
        const latest = [...FakeChannel.posted].reverse().find((message) => (message as { kind?: string }).kind === 'state') as { snapshot: { bubble: unknown } };
        expect(latest.snapshot.bubble).toBeNull();
      });
      mocks.invoke.mockClear();

      useLiveVideoStore.setState({
        phase: 'speaking', assistantText: '好的',
        transcript: [
          { id: 'u1', role: 'user', text: '第一句', final: true },
          { id: 'a1', role: 'assistant', text: '好的', final: true },
        ],
      } as never);
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_bubble_show'));
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_bubble_hide'), { timeout: 1500 });
    } finally {
      stop();
    }
  });

  it('电话进行中 HUD 输入按当前电话分流，并清掉听写气泡；主输入框不再抢自动化', async () => {
    useDualBrainStore.setState({ enabled: true });
    const httpSubmit = vi.fn();
    useHttpAutomationStore.setState({ active: true, submit: httpSubmit } as never);
    useVoiceStore.setState({ lastDictation: '听写的一句' });
    expect(await handleVoiceHudAction({ type: 'submit', text: '打开设置' })).toEqual({ ok: true });
    expect(httpSubmit).toHaveBeenCalledWith('打开设置');
    expect(useVoiceStore.getState().lastDictation).toBe('');
    expect(mocks.dispatch).not.toHaveBeenCalled();

    useHttpAutomationStore.setState({ active: false } as never);
    const liveSubmit = vi.fn();
    useLiveVideoStore.setState({ active: true, submitInstruction: liveSubmit } as never);
    expect(await handleVoiceHudAction({ type: 'submit', text: '往后滑' })).toEqual({ ok: true });
    expect(liveSubmit).toHaveBeenCalledWith('往后滑');
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it('听写文字也能进气泡：浮层可见时显示最新听写，发送/输入清空后气泡隐藏', async () => {
    const stop = startVoiceHudBridge();
    try {
      const overlay = new FakeChannel(VOICE_HUD_CHANNEL);
      useVoiceHudStore.getState().setVisible(true);
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_hud_open', { drawer: false }));
      mocks.invoke.mockClear();
      useVoiceStore.setState({ lastDictation: '帮我打开设置' });
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_bubble_show'));
      await vi.waitFor(() => {
        const latest = [...FakeChannel.posted].reverse().find((message) => (message as { kind?: string }).kind === 'state') as { snapshot: { bubble: unknown; mode: string; active: boolean } };
        expect(latest.snapshot.bubble).toEqual({ role: 'user', text: '帮我打开设置' });
        expect(latest.snapshot).toMatchObject({ mode: 'idle', active: false });
      });
      useVoiceStore.getState().clearDictation();
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_bubble_hide'));
      overlay.close();
    } finally {
      stop();
    }
  });

  it('关闭对话气泡开关会隐藏气泡并把最新对话留在快照给输入框；不自动消失，打开后恢复气泡', async () => {
    const stop = startVoiceHudBridge({ bubbleTtlMs: { user: 300, assistant: 300 } });
    try {
      const overlay = new FakeChannel(VOICE_HUD_CHANNEL);
      const latestState = (): { snapshot: { bubble: { role: string; text: string } | null; settings: { bubbleEnabled: boolean } } } =>
        [...FakeChannel.posted].reverse().find((message) => (message as { kind?: string }).kind === 'state') as { snapshot: { bubble: { role: string; text: string } | null; settings: { bubbleEnabled: boolean } } };
      useVoiceHudStore.getState().setVisible(true);
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_hud_open', { drawer: false }));
      useLiveVideoStore.setState({
        active: true, phase: 'listening', activity: null, feedback: null, error: null,
        userText: '帮我打开设置', assistantText: '',
        transcript: [{ id: 'u1', role: 'user', text: '帮我打开设置', final: true }],
      } as never);
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_bubble_show'));
      mocks.invoke.mockClear();

      overlay.postMessage({ kind: 'action', id: 'bubble-off', action: { type: 'toggle-bubble' } });
      await vi.waitFor(() => expect(useVoiceHudStore.getState().bubbleEnabled).toBe(false));
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_bubble_hide'));
      await vi.waitFor(() => expect(FakeChannel.posted).toContainEqual({ kind: 'ack', id: 'bubble-off', ok: true }));
      await vi.waitFor(() => {
        expect(latestState().snapshot.bubble).toEqual({ role: 'user', text: '帮我打开设置' });
        expect(latestState().snapshot.settings.bubbleEnabled).toBe(false);
      });
      expect(window.localStorage.getItem('gamepilot.voice-hud.bubble.v1')).toBe('0');

      // While the bubble is off the dialogue stays in the snapshot (input fallback) and does not TTL away.
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(mocks.invoke.mock.calls.filter(([command]) => command === 'voice_bubble_hide')).toHaveLength(1);
      expect(latestState().snapshot.bubble).toEqual({ role: 'user', text: '帮我打开设置' });
      mocks.invoke.mockClear();

      overlay.postMessage({ kind: 'action', id: 'bubble-on', action: { type: 'toggle-bubble' } });
      await vi.waitFor(() => expect(useVoiceHudStore.getState().bubbleEnabled).toBe(true));
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_bubble_show'));
      await vi.waitFor(() => expect(latestState().snapshot.bubble).toEqual({ role: 'user', text: '帮我打开设置' }));
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_bubble_hide'), { timeout: 1500 });
      await vi.waitFor(() => expect(latestState().snapshot.bubble).toBeNull());
    } finally {
      stop();
    }
  });

  it('AI 标注出现时显示穿透画布层，清空后隐藏且不移动浮层', async () => {
    const stop = startVoiceHudBridge();
    try {
      const overlay = new FakeChannel(VOICE_HUD_CHANNEL);
      useVoiceHudStore.setState({ visible: true });
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_hud_open', { drawer: false }));
      mocks.invoke.mockClear();
      FakeChannel.posted = [];

      useAiInkStore.getState().addMarks(buildAiInkMarks(
        { shape: 'label', x: 0.5, y: 0.5, text: '手机在这里' },
        { x: 0, y: 0, width: 800, height: 600 },
        { now: Date.now(), prefix: 'ai-test' },
      ));
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_ink_show', { drawing: false }));
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_hud_open', { drawer: false }));
      expect(mocks.invoke).not.toHaveBeenCalledWith('voice_ink_show', { drawing: true });
      await vi.waitFor(() => {
        const latest = [...FakeChannel.posted].reverse().find((message) => (message as { kind?: string }).kind === 'state') as { snapshot: { aiInk: unknown[] } };
        expect(latest.snapshot.aiInk).toHaveLength(1);
      });
      mocks.invoke.mockClear();

      overlay.postMessage({ kind: 'action', id: 'clear-ai', action: { type: 'clear-ink' } });
      await vi.waitFor(() => expect(useAiInkStore.getState().marks).toHaveLength(0));
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_ink_hide'));
      await vi.waitFor(() => expect(FakeChannel.posted).toContainEqual({ kind: 'ack', id: 'clear-ai', ok: true }));
      expect(FakeChannel.posted).toContainEqual({ kind: 'ink-clear' });
    } finally {
      stop();
      useAiInkStore.getState().clear();
    }
  });

  it('持久化为显示时桥接启动会打开原生浮层', async () => {
    useVoiceHudStore.setState({ visible: true });
    const stop = startVoiceHudBridge();
    try {
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_hud_open', { drawer: false }));
    } finally {
      stop();
    }
  });

  it('浮层关闭动作隐藏 HUD/画布窗口并把可见偏好写回 false', async () => {
    useVoiceHudStore.setState({ visible: true });
    const stop = startVoiceHudBridge();
    try {
      const overlay = new FakeChannel(VOICE_HUD_CHANNEL);
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_hud_open', { drawer: false }));
      mocks.invoke.mockClear();
      FakeChannel.posted = [];
      overlay.postMessage({ kind: 'action', id: 'close-1', action: { type: 'close' } });
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_hud_close'));
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('voice_ink_hide'));
      await vi.waitFor(() => expect(useVoiceHudStore.getState().visible).toBe(false));
      await vi.waitFor(() => expect(FakeChannel.posted).toContainEqual({ kind: 'ack', id: 'close-1', ok: true }));
    } finally {
      stop();
    }
  });
});
