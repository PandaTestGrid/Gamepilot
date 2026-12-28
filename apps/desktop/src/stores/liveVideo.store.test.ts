import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { aiChat } from '@/lib/rpc';
import { useDeviceStore } from '@/stores/device.store';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useChatStore } from '@/stores/chat.store';
import { useDryRunStore } from '@/stores/dryRun.store';
import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { useToastStore } from '@/stores/toast.store';

const mocks = vi.hoisted(() => ({
  handler: null as ((notification: { method: string; params: Record<string, unknown> }) => void) | null,
  start: vi.fn(),
  push: vi.fn(),
  interrupt: vi.fn(),
  stop: vi.fn(),
  toolResult: vi.fn(),
  taskOutcome: vi.fn(),
  fetchFrame: vi.fn(),
  open: vi.fn(),
  mediaStop: vi.fn(),
  interruptOutput: vi.fn(),
  playPcm: vi.fn(),
  captionStatus: vi.fn(),
  stt: vi.fn(),
  chat: vi.fn<typeof aiChat>(),
  cancelChat: vi.fn(),
  acquireAgent: vi.fn(),
  releaseAgent: vi.fn(),
  agentTasks: vi.fn(),
  runStatus: vi.fn(),
  deviceTap: vi.fn(),
  held: vi.fn(),
  key: vi.fn(),
  swipe: vi.fn(),
  scroll: vi.fn(),
  startApp: vi.fn(),
  listApps: vi.fn(),
  onChunk: null as ((audioBase64: string) => void) | null,
  egress: vi.fn(() => Promise.resolve(true)),
}));

vi.mock('@/lib/rpc', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  liveVideoStart: mocks.start,
  liveVideoPush: mocks.push,
  liveVideoInterrupt: mocks.interrupt,
  liveVideoStop: mocks.stop,
  liveVideoToolResult: mocks.toolResult,
  liveVideoTaskOutcome: mocks.taskOutcome,
  aiSttLocalStatus: mocks.captionStatus,
  aiStt: mocks.stt,
  aiChat: mocks.chat,
  aiChatCancel: mocks.cancelChat,
  graphGet: vi.fn(() => Promise.resolve({ flow: null })),
  fetchFrameDataUrl: mocks.fetchFrame,
  acquireAgentControl: mocks.acquireAgent,
  releaseAgentControl: mocks.releaseAgent,
  agentTasks: mocks.agentTasks,
  runStatus: mocks.runStatus,
  deviceTap: mocks.deviceTap,
  deviceHeldKeys: mocks.held,
  deviceKey: mocks.key,
  deviceSwipe: mocks.swipe,
  deviceScroll: mocks.scroll,
  onEngineNotification: vi.fn((handler: typeof mocks.handler) => {
    const previous = mocks.handler;
    mocks.handler = (message) => { previous?.(message); handler?.(message); };
    return Promise.resolve(() => undefined);
  }),
}));
vi.mock('@/lib/rpc/android', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  startAndroidApp: mocks.startApp,
}));
vi.mock('@/lib/rpc/device-apps', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listDeviceApps: mocks.listApps,
}));
vi.mock('@/lib/ai/egress-consent', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ensureEgressConsent: mocks.egress,
}));
vi.mock('@/lib/voice/live-audio-media', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  openLiveDuplexMedia: mocks.open.mockImplementation((onChunk: (audioBase64: string) => void) => {
    mocks.onChunk = onChunk;
    return Promise.resolve({
      analyser: {},
      outputAnalyser: {},
      stop: mocks.mediaStop,
      interruptOutput: mocks.interruptOutput,
      playPcm: mocks.playPcm,
    });
  }),
}));

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve: () => resolve() };
}

beforeEach(async () => {
  await useLiveVideoStore.getState().stop();
  useChatStore.getState().clear();
  vi.clearAllMocks();
  window.localStorage.clear();
  mocks.start.mockResolvedValue({ sessionId: 'live-1' });
  mocks.push.mockResolvedValue({ ok: true });
  mocks.interrupt.mockResolvedValue({ ok: true });
  mocks.stop.mockResolvedValue({ ok: true });
  mocks.toolResult.mockResolvedValue({ ok: true });
  mocks.taskOutcome.mockResolvedValue({ ok: true });
  mocks.fetchFrame.mockResolvedValue('data:image/jpeg;base64,/9j/2Q==');
  mocks.playPcm.mockReturnValue(undefined);
  mocks.captionStatus.mockResolvedValue({ models: [{ spec: 'sensevoice:int8', installed: true }], runtimeAvailable: true });
  mocks.stt.mockResolvedValue({ text: '打开背包。' });
  mocks.chat.mockImplementation(({ requestId }) => Promise.resolve({ requestId }));
  mocks.cancelChat.mockResolvedValue({ cancelled: true });
  mocks.acquireAgent.mockResolvedValue({ ok: true });
  mocks.releaseAgent.mockResolvedValue({ ok: true });
  mocks.agentTasks.mockResolvedValue({ tasks: [] });
  mocks.runStatus.mockResolvedValue({ running: false, runningWorkflowRoots: [] });
  mocks.deviceTap.mockResolvedValue({ ok: true });
  mocks.swipe.mockResolvedValue({ ok: true });
  mocks.scroll.mockResolvedValue({ ok: true });
  mocks.startApp.mockResolvedValue({ ok: true });
  mocks.egress.mockResolvedValue(true);
  mocks.listApps.mockResolvedValue({
    apps: [
      { packageName: 'com.tencent.mm', name: '微信' },
      { packageName: 'com.android.settings', name: '设置' },
    ],
  });
  useDeviceStore.setState({ activeId: 'device-1' });
  const model = { id: 'test', label: 'Test', baseUrl: 'https://example.test', apiKey: '', model: 'test' };
  useAiModelsStore.setState({ models: [model], activeId: model.id });
  useChatStore.setState({ permission: 'full' });
  useDryRunStore.setState({ enabled: false, markers: {} });
  useLiveVideoStore.setState({
    baseUrl: 'https://api.modelbest.cn',
    apiKey: 'test-key',
    model: 'MiniCPM-o-5.5',
    active: false,
    phase: 'idle',
    sessionId: null,
    analyser: null,
    outputAnalyser: null,
    activity: null,
    error: null,
    userText: '',
    assistantText: '',
    transcript: [],
    captionIssue: null,
  });
});

async function callLiveTool(name: string, args: object): Promise<Record<string, unknown>> {
  const id = `direct-${mocks.toolResult.mock.calls.length}`;
  mocks.handler?.({
    method: 'live.video.event',
    params: {
      sessionId: 'live-1',
      type: 'tool_call',
      toolCallId: id,
      toolName: name,
      arguments: JSON.stringify(args),
    },
  });
  await vi.waitFor(() => expect(mocks.toolResult).toHaveBeenCalledWith('live-1', id, expect.any(String)));
  return JSON.parse(String(mocks.toolResult.mock.calls.at(-1)?.[2])) as Record<string, unknown>;
}

describe('MiniCPM-o 音视频双工 store', () => {
  it('未允许外发语音或画面时不启动双工会话', async () => {
    useChatStore.setState({ permission: 'control' });
    mocks.egress.mockResolvedValueOnce(false);
    await useLiveVideoStore.getState().start();
    expect(mocks.egress).toHaveBeenCalledWith('https://api.modelbest.cn', 'audio', 'control');
    expect(mocks.start).not.toHaveBeenCalled();
    expect(useLiveVideoStore.getState().active).toBe(false);
    expect(useLiveVideoStore.getState().error).toContain('未允许把语音发送');

    mocks.egress.mockReset();
    mocks.egress.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await useLiveVideoStore.getState().start();
    expect(mocks.egress).toHaveBeenNthCalledWith(1, 'https://api.modelbest.cn', 'audio', 'control');
    expect(mocks.egress).toHaveBeenNthCalledWith(2, 'https://api.modelbest.cn', 'screen', 'control');
    expect(mocks.start).not.toHaveBeenCalled();
    expect(useLiveVideoStore.getState().error).toContain('未允许把画面发送');
  });

  it('Android 返回、滑动、启动应用由双工直接执行，不委派 Agent', async () => {
    useDeviceStore.setState({
      activeId: 'android:1',
      devices: [{ id: 'android:1', name: 'phone', uri: 'Android:///?serial=1', kind: 'android', status: 'connected', resolution: [1080, 2400], fps: 30 }],
    });
    await useLiveVideoStore.getState().start();
    try {
      expect(mocks.start).toHaveBeenCalledWith(expect.objectContaining({ deviceKind: 'android' }));
      expect(await callLiveTool('android_key', { key: 'back' })).toMatchObject({ status: 'ok' });
      expect(mocks.key).toHaveBeenCalledWith('android:1', 'back', expect.any(String));
      expect(await callLiveTool('android_key', { key: 'volume_mute' })).toMatchObject({ status: 'ok' });
      expect(mocks.key).toHaveBeenCalledWith('android:1', 'volume_mute', expect.any(String));

      expect(await callLiveTool('swipe_direction', { direction: 'up' })).toMatchObject({ status: 'ok' });
      expect(mocks.swipe).toHaveBeenCalledWith('android:1', 0.5, 0.78, 0.5, 0.22, 260, expect.any(String));

      expect(await callLiveTool('android_launch_app', { app: '微信' })).toMatchObject({ status: 'ok' });
      expect(mocks.listApps).toHaveBeenCalledWith('android:1');
      expect(mocks.startApp).toHaveBeenCalledWith('android:1', 'com.tencent.mm');
      expect(mocks.stt).not.toHaveBeenCalled();
    } finally {
      await useLiveVideoStore.getState().stop();
    }
  });

  it('Windows 快捷指令直接发送按键组合，平台不符时拒绝', async () => {
    useDeviceStore.setState({
      activeId: 'windows:1',
      devices: [{ id: 'windows:1', name: 'game', uri: 'Windows:///?hwnd=1&post=hybrid', kind: 'windows', status: 'connected', resolution: [1920, 1080], fps: 20 }],
    });
    await useLiveVideoStore.getState().start();
    try {
      expect(await callLiveTool('windows_shortcut', { action: 'show_desktop' })).toMatchObject({ status: 'ok' });
      expect(mocks.key).toHaveBeenCalledWith('windows:1', 'win+d', expect.any(String));
      expect(await callLiveTool('windows_shortcut', { action: 'screenshot' })).toMatchObject({ status: 'ok' });
      expect(mocks.key).toHaveBeenCalledWith('windows:1', 'win+shift+s', expect.any(String));
    } finally {
      await useLiveVideoStore.getState().stop();
    }

    mocks.key.mockClear();
    useDeviceStore.setState({
      activeId: 'android:1',
      devices: [{ id: 'android:1', name: 'phone', uri: 'Android:///?serial=1', kind: 'android', status: 'connected', resolution: [1080, 2400], fps: 30 }],
    });
    await useLiveVideoStore.getState().start();
    try {
      const rejected = await callLiveTool('windows_shortcut', { action: 'show_desktop' });
      expect(rejected).toMatchObject({ status: 'error' });
      expect(String(rejected.message)).toContain('仅支持 Windows');
      expect(mocks.key).not.toHaveBeenCalled();
    } finally {
      await useLiveVideoStore.getState().stop();
    }
  });

  it('iOS 按键、macOS 快捷键和电脑滚轮直连执行，macOS 窗口按 id 识别', async () => {
    useDeviceStore.setState({
      activeId: 'ios:1',
      devices: [{ id: 'ios:1', name: 'iPhone', uri: 'iOS:///?udid=1', kind: 'ios', status: 'connected', resolution: [1179, 2556], fps: 30 }],
    });
    await useLiveVideoStore.getState().start();
    try {
      expect(mocks.start).toHaveBeenLastCalledWith(expect.objectContaining({ deviceKind: 'ios' }));
      expect(await callLiveTool('ios_key', { key: 'home' })).toMatchObject({ status: 'ok' });
      expect(mocks.key).toHaveBeenCalledWith('ios:1', 'home', expect.any(String));
      expect(await callLiveTool('windows_shortcut', { action: 'show_desktop' })).toMatchObject({ status: 'error' });
    } finally {
      await useLiveVideoStore.getState().stop();
    }

    mocks.key.mockClear();
    mocks.scroll.mockClear();
    useDeviceStore.setState({
      activeId: 'macos:7',
      devices: [{ id: 'macos:7', name: 'Safari', uri: 'Mac:///?window=7', kind: 'windows', status: 'connected', resolution: [1440, 900], fps: 30 }],
    });
    await useLiveVideoStore.getState().start();
    try {
      expect(mocks.start).toHaveBeenLastCalledWith(expect.objectContaining({ deviceKind: 'macos' }));
      expect(await callLiveTool('macos_shortcut', { action: 'spotlight' })).toMatchObject({ status: 'ok' });
      expect(mocks.key).toHaveBeenCalledWith('macos:7', 'cmd+space', expect.any(String));
      expect(await callLiveTool('mouse_scroll', { direction: 'up', amount: 2 })).toMatchObject({ status: 'ok' });
      expect(mocks.scroll).toHaveBeenCalledWith('macos:7', 0.5, 0.5, 0, 2, expect.any(String));
      const rejected = await callLiveTool('windows_shortcut', { action: 'show_desktop' });
      expect(rejected).toMatchObject({ status: 'error' });
      expect(String(rejected.message)).toContain('仅支持 Windows');
    } finally {
      await useLiveVideoStore.getState().stop();
    }
  });

  it('应用名找不到时不发送启动请求', async () => {
    useDeviceStore.setState({
      activeId: 'android:1',
      devices: [{ id: 'android:1', name: 'phone', uri: 'Android:///?serial=1', kind: 'android', status: 'connected', resolution: [1080, 2400], fps: 30 }],
    });
    await useLiveVideoStore.getState().start();
    try {
      const missing = await callLiveTool('android_launch_app', { app: '不存在的应用' });
      expect(missing).toMatchObject({ status: 'error' });
      expect(String(missing.message)).toContain('没有找到应用');
      expect(mocks.startApp).not.toHaveBeenCalled();
    } finally {
      await useLiveVideoStore.getState().stop();
    }
  });

  it('把回复播放分析器交给形象层，挂断时清空', async () => {
    await useLiveVideoStore.getState().start();
    expect(useLiveVideoStore.getState().outputAnalyser).not.toBeNull();
    await useLiveVideoStore.getState().stop();
    expect(useLiveVideoStore.getState().outputAnalyser).toBeNull();
  });

  it('空识别噪声不打断直接操作，识别出真实用户文字后才允许插话', async () => {
    const tap = deferred();
    mocks.deviceTap.mockReturnValue(tap.promise);
    await useLiveVideoStore.getState().start();
    try {
      mocks.handler?.({
        method: 'live.video.event',
        params: {
          sessionId: 'live-1',
          type: 'tool_call',
          toolCallId: 'noise-click',
          toolName: 'tap_screen',
          arguments: '{"x":0.3,"y":0.5}',
        },
      });
      await vi.waitFor(() => expect(mocks.deviceTap).toHaveBeenCalledOnce());
      expect(useLiveVideoStore.getState().activity).toBe('正在点击画面…');

      useLiveVideoStore.getState().updateUserTranscript({ id: 'ambient', text: '', final: true });
      expect(useLiveVideoStore.getState().activity).toBe('正在点击画面…');
      expect(useLiveVideoStore.getState().feedback).toBeNull();

      useLiveVideoStore.getState().updateUserTranscript({ id: 'real-user', text: '我在听', final: false });
      expect(useLiveVideoStore.getState().activity).toBeNull();
      expect(useLiveVideoStore.getState().feedback).toBe('已打断');
      useLiveVideoStore.getState().updateUserTranscript({ id: 'real-user', text: '我在听', final: true });
      expect(useLiveVideoStore.getState().feedback).toBe('已打断');
      tap.resolve();
      await vi.waitFor(() => expect(mocks.toolResult).toHaveBeenCalledOnce());
    } finally {
      tap.resolve();
      await useLiveVideoStore.getState().stop();
    }
  });

  it('将麦克风分块交给本地识别，AI 先答也会在原位补齐“你”的发言', async () => {
    await useLiveVideoStore.getState().start();
    try {
      const input = mocks.open.mock.calls.at(-1)?.[1] as (pcm: Float32Array, rate: number) => void;
      for (let i = 0; i < 8; i++) input(new Float32Array(2048).fill(0.1), 16_000);
      mocks.handler?.({ method: 'live.video.event', params: { sessionId: 'live-1', type: 'text', text: '好的。' } });
      for (let i = 0; i < 10; i++) input(new Float32Array(2048), 16_000);
      await vi.waitFor(() => expect(useLiveVideoStore.getState().transcript).toMatchObject([
        { role: 'user', text: '打开背包。', final: true },
        { role: 'assistant', text: '好的。' },
      ]));
      const request = mocks.stt.mock.calls.at(-1)?.[0] as { audioBase64: string };
      expect(request).toMatchObject({ protocol: 'local', model: 'sensevoice:int8' });
      expect(request.audioBase64).toMatch(/^UklGR/);
    } finally {
      await useLiveVideoStore.getState().stop();
    }
  });

  it('旧引擎不重复请求不支持的本地模型，服务端返回的用户字幕也能显示', async () => {
    mocks.captionStatus.mockResolvedValueOnce({ models: [{ spec: 'whisper:small', installed: true }], runtimeAvailable: true });
    await useLiveVideoStore.getState().start();
    try {
      const input = mocks.open.mock.calls.at(-1)?.[1] as (pcm: Float32Array, rate: number) => void;
      input(new Float32Array(32_000).fill(0.15), 16_000);
      input(new Float32Array(16_000), 16_000);
      expect(useLiveVideoStore.getState().captionIssue).toContain('重启 GamePilot');
      expect(mocks.stt).not.toHaveBeenCalled();
      for (const [type, text] of [['user_transcript', '打开背包'], ['text', '好的。']]) {
        mocks.handler?.({ method: 'live.video.event', params: { sessionId: 'live-1', type, text } });
      }
      expect(useLiveVideoStore.getState().transcript).toMatchObject([
        { role: 'user', text: '打开背包', final: true },
        { role: 'assistant', text: '好的。' },
      ]);
      expect(useLiveVideoStore.getState()).toMatchObject({ active: true, captionIssue: null });
    } finally {
      await useLiveVideoStore.getState().stop();
    }
  });

  it('识别请求实际报未知模型时只尝试一次，挂断后下一通重新检查', async () => {
    mocks.stt.mockRejectedValueOnce(new Error('引擎返回错误: 未知的本地语音模型：sensevoice:int8'));
    const speak = () => {
      const input = mocks.open.mock.calls.at(-1)?.[1] as (pcm: Float32Array, rate: number) => void;
      input(new Float32Array(16_000).fill(0.2), 16_000);
      input(new Float32Array(16_000), 16_000);
    };
    await useLiveVideoStore.getState().start();
    try {
      speak();
      await vi.waitFor(() => expect(useLiveVideoStore.getState().captionIssue).toContain('重启 GamePilot'));
      speak();
      expect(mocks.stt).toHaveBeenCalledOnce();
      expect(useLiveVideoStore.getState().active).toBe(true);
      await useLiveVideoStore.getState().stop();
      expect(useLiveVideoStore.getState().captionIssue).toBeNull();
      await useLiveVideoStore.getState().start();
      speak();
      await vi.waitFor(() => expect(useLiveVideoStore.getState().transcript).toMatchObject([
        { role: 'user', text: '打开背包。', final: true },
      ]));
      expect(mocks.captionStatus).toHaveBeenCalledTimes(2);
    } finally {
      await useLiveVideoStore.getState().stop();
    }
  });

  it('把双方发言保留为通话记录，打断后下一段回复不拼到旧字幕', async () => {
    await useLiveVideoStore.getState().start();
    const speak = (text: string) => mocks.handler?.({
      method: 'live.video.event', params: { sessionId: 'live-1', type: 'text', text },
    });
    speak('好的，');
    speak('马上打开。');
    expect(useLiveVideoStore.getState().transcript).toEqual([
      expect.objectContaining({ role: 'assistant', text: '好的，马上打开。', final: false }),
    ]);
    mocks.handler?.({
      method: 'live.video.event', params: { sessionId: 'live-1', type: 'interrupted' },
    });
    speak('下一段。');
    expect(useLiveVideoStore.getState().transcript.map((entry) => entry.text)).toEqual([
      '好的，马上打开。', '下一段。',
    ]);
    expect(useLiveVideoStore.getState().transcript[0]?.final).toBe(true);
    useLiveVideoStore.getState().updateUserTranscript({ id: 'voice-1', text: '打开背', final: false });
    useLiveVideoStore.getState().updateUserTranscript({ id: 'voice-1', text: '打开背包。', final: true });
    expect(useLiveVideoStore.getState().transcript.at(-1)).toMatchObject({
      role: 'user', text: '打开背包。', final: true,
    });
    await useLiveVideoStore.getState().stop();
    expect(useLiveVideoStore.getState().transcript).toHaveLength(3);
    await useLiveVideoStore.getState().start();
    expect(useLiveVideoStore.getState().transcript).toEqual([]);
    await useLiveVideoStore.getState().stop();
  });

  it('双工 key_down 持续按住 W，追加 A、跳跃、只松 A，最后停止统一释放', async () => {
    useDeviceStore.setState({
      activeId: 'windows:1',
      devices: [{ id: 'windows:1', name: 'game', uri: 'Windows:///?hwnd=1&post=hybrid',
        kind: 'windows', status: 'connected', resolution: [1920, 1080], fps: 20 }],
    });
    mocks.key.mockResolvedValue({ ok: true });
    mocks.held.mockResolvedValueOnce({ heldKeys: ['w'] })
      .mockResolvedValueOnce({ heldKeys: ['w', 'a'] }).mockResolvedValueOnce({ heldKeys: ['w'] });
    await useLiveVideoStore.getState().start();
    const tool = async (name: string, args: object) => {
      const id = 'hold-' + mocks.toolResult.mock.calls.length;
      mocks.handler?.({ method: 'live.video.event', params: {
        sessionId: 'live-1', type: 'tool_call', toolCallId: id, toolName: name, arguments: JSON.stringify(args),
      } });
      await vi.waitFor(() => expect(mocks.toolResult).toHaveBeenCalledWith('live-1', id, expect.any(String)));
      return JSON.parse(String(mocks.toolResult.mock.calls.at(-1)?.[2])) as Record<string, unknown>;
    };
    try {
      expect(await tool('key_down', { key: 'W' })).toMatchObject({ status: 'ok', heldKeys: ['w'] });
      const owner = mocks.acquireAgent.mock.calls[0]?.[1] as string;
      expect(mocks.held).toHaveBeenCalledWith('windows:1', owner, 'down', ['w']);
      expect(useLiveVideoStore.getState().activity).toBe('按住 W');
      useLiveVideoStore.getState().updateUserTranscript({ id: 'noise', text: '', final: true });
      expect(await tool('task_control', { op: 'status' })).toMatchObject({ status: 'holding', heldKeys: ['w'] });
      useLiveVideoStore.getState().updateUserTranscript({ id: 'voice-next', text: '继续走', final: false });
      expect(await tool('task_control', { op: 'status' })).toMatchObject({ status: 'holding', heldKeys: ['w'] });
      expect(await tool('key_down', { key: 'a' })).toMatchObject({ heldKeys: ['w', 'a'] });
      expect(await tool('press_key', { key: 'space' })).toMatchObject({ status: 'ok' });
      expect(mocks.key).toHaveBeenCalledWith('windows:1', 'space', owner);
      expect(await tool('key_up', { key: 'a' })).toMatchObject({ heldKeys: ['w'] });
      expect(mocks.acquireAgent).toHaveBeenCalledOnce();
      expect(mocks.releaseAgent).not.toHaveBeenCalled();
      await tool('task_control', { op: 'stop' });
      expect(mocks.releaseAgent).toHaveBeenCalledWith('windows:1', owner);
    } finally {
      await useLiveVideoStore.getState().stop();
    }
  });

  it.each([{ x: 0.5 }, { x: 100, y: 200 }, { x: null, y: 0.4 }, { x: -0.2, y: 0.5 }])(
    '拒绝非法点击 %j，不发送输入并给出错误',
    async (args) => {
      await useLiveVideoStore.getState().start();
      mocks.handler?.({
        method: 'live.video.event',
        params: { sessionId: 'live-1', type: 'tool_call', toolCallId: 'bad-tap',
          toolName: 'tap_screen', arguments: JSON.stringify(args) },
      });
      await vi.waitFor(() => expect(mocks.toolResult).toHaveBeenCalledOnce());
      expect(useLiveVideoStore.getState().feedback).toContain('未发送操作');
      expect(mocks.deviceTap).not.toHaveBeenCalled();
      expect(mocks.acquireAgent).not.toHaveBeenCalled();
      await useLiveVideoStore.getState().stop();
    },
  );

  it('前台激活被拒绝时显示原因，不当作点击成功', async () => {
    mocks.deviceTap.mockRejectedValueOnce(new Error('没能把窗口切到前台'));
    await useLiveVideoStore.getState().start();
    mocks.handler?.({
      method: 'live.video.event',
      params: { sessionId: 'live-1', type: 'tool_call', toolCallId: 'focus',
        toolName: 'tap_screen', arguments: '{"x":0.4,"y":0.6}' },
    });
    await vi.waitFor(() => expect(mocks.toolResult).toHaveBeenCalledOnce());
    expect(mocks.toolResult).toHaveBeenCalledWith('live-1', 'focus', expect.stringContaining('"status":"error"'));
    expect(useLiveVideoStore.getState().feedback).toContain('请先切到目标窗口');
    expect(mocks.releaseAgent).toHaveBeenCalledOnce();
    await useLiveVideoStore.getState().stop();
  });

  it('服务端丢弃的缺参点击只显示提示，双工仍在监听', async () => {
    await useLiveVideoStore.getState().start();
    mocks.handler?.({
      method: 'live.video.event',
      params: { sessionId: 'live-1', type: 'tool_error', message: '模型点击参数无效，未发送点击' },
    });
    expect(useLiveVideoStore.getState()).toMatchObject({
      feedback: '模型点击参数无效，未发送点击', active: true, phase: 'listening',
    });
    expect(mocks.deviceTap).not.toHaveBeenCalled();
    await useLiveVideoStore.getState().stop();
  });

  it('把每秒音频与当前设备 JPEG 成对发送，并播放返回音频、支持打断与结束', async () => {
    await useLiveVideoStore.getState().start();
    expect(useLiveVideoStore.getState()).toMatchObject({ active: true, phase: 'listening', sessionId: 'live-1' });
    expect(mocks.start).toHaveBeenCalledWith({
      apiKey: 'test-key',
      baseUrl: 'https://api.modelbest.cn',
      model: 'MiniCPM-o-5.5',
    });

    mocks.onChunk?.('AQID');
    await vi.waitFor(() => expect(mocks.push).toHaveBeenCalledWith('live-1', 'AQID', '/9j/2Q=='));
    expect(mocks.fetchFrame).toHaveBeenCalledWith('device-1');

    mocks.handler?.({
      method: 'live.video.event',
      params: { sessionId: 'live-1', type: 'audio', audioBase64: 'AAAAAA==', sampleRate: 24_000 },
    });
    expect(useLiveVideoStore.getState().phase).toBe('speaking');
    expect(mocks.playPcm).toHaveBeenCalledWith(new Uint8Array([0, 0, 0, 0]), 24_000);

    mocks.handler?.({
      method: 'live.video.event',
      params: { sessionId: 'live-1', type: 'text', text: '你好' },
    });
    expect(useLiveVideoStore.getState().assistantText).toBe('你好');

    useLiveVideoStore.getState().interrupt();
    expect(mocks.interrupt).toHaveBeenCalledWith('live-1');
    expect(mocks.interruptOutput).toHaveBeenCalledOnce();

    await useLiveVideoStore.getState().stop();
    expect(mocks.stop).toHaveBeenCalledWith('live-1');
    expect(mocks.mediaStop).toHaveBeenCalled();
    expect(useLiveVideoStore.getState().active).toBe(false);
  });

  it('上行按顺序串行发送，每一段音频都有自己的画面', async () => {
    const firstPush = deferred();
    mocks.fetchFrame
      .mockResolvedValueOnce('data:image/jpeg;base64,ZnJhbWUx')
      .mockResolvedValueOnce('data:image/jpeg;base64,ZnJhbWUy');
    mocks.push.mockImplementationOnce(() => firstPush.promise).mockResolvedValueOnce({ ok: true });

    await useLiveVideoStore.getState().start();
    mocks.onChunk?.('YXVkaW8x');
    mocks.onChunk?.('YXVkaW8y');

    await vi.waitFor(() => expect(mocks.push).toHaveBeenCalledTimes(1));
    expect(mocks.fetchFrame).toHaveBeenCalledTimes(1);
    expect(mocks.push).toHaveBeenNthCalledWith(1, 'live-1', 'YXVkaW8x', 'ZnJhbWUx');

    firstPush.resolve();
    await vi.waitFor(() => expect(mocks.push).toHaveBeenCalledTimes(2));
    expect(mocks.push).toHaveBeenNthCalledWith(2, 'live-1', 'YXVkaW8y', 'ZnJhbWUy');
    await useLiveVideoStore.getState().stop();
  });

  it('没有麦克风 Key 或没有选中设备时不建立会话', async () => {
    useLiveVideoStore.setState({ apiKey: '' });
    await useLiveVideoStore.getState().start();
    expect(mocks.start).not.toHaveBeenCalled();
    expect(useLiveVideoStore.getState().error).toContain('双工 API Key 或短期令牌');

    useLiveVideoStore.setState({ apiKey: 'test-key' });
    useDeviceStore.setState({ activeId: '' });
    await useLiveVideoStore.getState().start();
    expect(mocks.start).not.toHaveBeenCalled();
    expect(useLiveVideoStore.getState().error).toBe('请先连接并选择设备');
  });

  it('设备没有 JPEG 画面帧时结束会话，不再发送纯音频', async () => {
    mocks.fetchFrame.mockResolvedValue(null);
    await useLiveVideoStore.getState().start();
    mocks.onChunk?.('AQID');

    await vi.waitFor(() => expect(useLiveVideoStore.getState().active).toBe(false));
    expect(mocks.push).not.toHaveBeenCalled();
    expect(useLiveVideoStore.getState().error).toBe('当前设备没有画面帧');
    expect(mocks.stop).toHaveBeenCalledWith('live-1');
    expect(mocks.mediaStop).toHaveBeenCalled();
  });

  it('远端协议错误关闭时给出明确提示', async () => {
    const push = vi.spyOn(useToastStore.getState(), 'push').mockReturnValue(1);
    await useLiveVideoStore.getState().start();
    mocks.handler?.({
      method: 'live.video.event',
      params: { sessionId: 'live-1', type: 'closed', reason: 'model_protocol_error' },
    });

    expect(useLiveVideoStore.getState()).toMatchObject({ active: false, phase: 'error', error: '实时模型协议错误' });
    expect(push).toHaveBeenCalledWith('实时模型协议错误', undefined, 'error');
  });

  it('委派立即返回任务编号，任务结束后主动回传实际结果并播放双工模型回复', async () => {
    await useLiveVideoStore.getState().start();
    const result = await callLiveTool('delegate_task', { message: '打开系统设置', mode: 'queue' });
    expect(result.status).toBe('running');
    expect(result.taskId).toBeTypeOf('string');
    expect(mocks.toolResult).toHaveBeenCalledOnce();
    expect(mocks.taskOutcome).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(mocks.chat).toHaveBeenCalledOnce());
    const requestId = useChatStore.getState().activeRequestId!;
    const finalReply = '已找到设置，还没修改。你想用浅色还是深色？';
    useChatStore.getState().handleEvent({ requestId, kind: 'done', content: finalReply });
    await vi.waitFor(() => expect(mocks.taskOutcome).toHaveBeenCalledExactlyOnceWith('live-1', {
      taskId: result.taskId, status: 'completed', result: finalReply,
    }));
    expect(mocks.toolResult).toHaveBeenCalledOnce();
    mocks.handler?.({ method: 'live.video.event', params: { sessionId: 'live-1', type: 'text', text: '你想用浅色还是深色？' } });
    mocks.handler?.({ method: 'live.video.event', params: { sessionId: 'live-1', type: 'audio', audioBase64: 'AAAAAA==' } });
    expect(mocks.playPcm).toHaveBeenCalledOnce();
    expect(useLiveVideoStore.getState()).toMatchObject({ phase: 'speaking', assistantText: '你想用浅色还是深色？' });
    expect(await callLiveTool('task_control', { op: 'status' })).toMatchObject({
      taskId: result.taskId, status: 'completed', result: finalReply,
    });
  });

  it('通知不抢在接单回执前面，播报通道失败时把结果留在字幕中', async () => {
    const ack = deferred();
    mocks.toolResult.mockReturnValueOnce(ack.promise);
    mocks.taskOutcome.mockRejectedValueOnce(new Error('通道不可用'));
    await useLiveVideoStore.getState().start();
    const task = await callLiveTool('delegate_task', { message: '查设置', mode: 'queue' });
    await vi.waitFor(() => expect(mocks.chat).toHaveBeenCalledOnce());
    useChatStore.getState().handleEvent({
      requestId: useChatStore.getState().activeRequestId!, kind: 'error', error: '没能读到当前画面',
    });
    await vi.waitFor(() => expect(useChatStore.getState().busy).toBe(false));
    expect(mocks.taskOutcome).not.toHaveBeenCalled();
    ack.resolve();
    await vi.waitFor(() => expect(useLiveVideoStore.getState().transcript.at(-1)).toMatchObject({
      role: 'assistant', text: '没能读到当前画面', final: true,
    }));
    expect(mocks.taskOutcome).toHaveBeenCalledExactlyOnceWith('live-1', {
      taskId: task.taskId, status: 'failed', result: '没能读到当前画面',
    });
    expect(mocks.toolResult).toHaveBeenCalledOnce();
  });

  it('挂断后不发送已经收尾但仍在等待接单回执的旧结果', async () => {
    const ack = deferred();
    mocks.toolResult.mockReturnValueOnce(ack.promise);
    await useLiveVideoStore.getState().start();
    await callLiveTool('delegate_task', { message: '查设置', mode: 'queue' });
    await vi.waitFor(() => expect(mocks.chat).toHaveBeenCalledOnce());
    useChatStore.getState().handleEvent({
      requestId: useChatStore.getState().activeRequestId!, kind: 'done', content: '已查到设置',
    });
    await vi.waitFor(() => expect(useChatStore.getState().busy).toBe(false));
    await useLiveVideoStore.getState().stop();
    await useLiveVideoStore.getState().start();
    ack.resolve();
    await ack.promise;
    await Promise.resolve();
    expect(mocks.taskOutcome).not.toHaveBeenCalled();
    expect(useLiveVideoStore.getState().transcript).toEqual([]);
  });

  it('双工引导当前任务，后续任务仍按队列等待', async () => {
    await useLiveVideoStore.getState().start();
    const first = await callLiveTool('delegate_task', { message: '查画质', mode: 'queue' });
    const queued = await callLiveTool('delegate_task', { message: '查音量', mode: 'queue' });
    expect(queued.status).toBe('queued');
    expect(await callLiveTool('delegate_task', { message: '只看不改', mode: 'steer', task_id: first.taskId })).toMatchObject({
      status: 'steering', taskId: first.taskId,
    });
    expect(mocks.cancelChat).not.toHaveBeenCalled();
    expect(mocks.chat).toHaveBeenCalledOnce();
    const finish = (content: string) => useChatStore.getState().handleEvent({
      requestId: useChatStore.getState().activeRequestId!, kind: 'done', content,
    });
    finish('旧回复');
    await vi.waitFor(() => expect(mocks.chat).toHaveBeenCalledTimes(2));
    expect(mocks.chat.mock.calls[1]?.[0].messages.at(-1)).toEqual({ role: 'user', content: '只看不改' });
    expect(useChatStore.getState().tasks.active?.id).toBe(first.taskId);
    finish('仅查看了画质');
    await vi.waitFor(() => expect(mocks.chat).toHaveBeenCalledTimes(3));
    expect(useChatStore.getState().tasks.active?.id).toBe(queued.taskId);
    expect(mocks.taskOutcome).toHaveBeenCalledExactlyOnceWith('live-1', {
      taskId: first.taskId, status: 'completed', result: '仅查看了画质',
    });
    finish('已查到音量');
    await vi.waitFor(() => expect(mocks.taskOutcome).toHaveBeenNthCalledWith(2, 'live-1', {
      taskId: queued.taskId, status: 'completed', result: '已查到音量',
    }));
  });

  it('键鼠接管后仍保持双工监听，拒绝旧指令，新的语音输入才重新开放', async () => {
    await useLiveVideoStore.getState().start();
    const sendTap = (toolCallId: string) => mocks.handler?.({
      method: 'live.video.event',
      params: { sessionId: 'live-1', type: 'tool_call', toolCallId,
        toolName: 'tap_screen', arguments: '{"x":0.3,"y":0.5}' },
    });
    mocks.handler?.({ method: 'safety.interrupt', params: { reason: 'manual_input', deviceId: 'device-1' } });
    expect(useLiveVideoStore.getState()).toMatchObject({ active: true, feedback: '用户已接管' });
    sendTap('stale');
    await vi.waitFor(() => expect(mocks.toolResult).toHaveBeenCalledOnce());
    expect(mocks.deviceTap).not.toHaveBeenCalled();
    useLiveVideoStore.getState().updateUserTranscript({ id: 'voice-fresh', text: '继续', final: false });
    sendTap('fresh');
    await vi.waitFor(() => expect(mocks.deviceTap).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(mocks.toolResult).toHaveBeenCalledTimes(2));
    await useLiveVideoStore.getState().stop();
  });

  it('简单点击由双工模型直接操作设备，不绕到后台 Agent', async () => {
    const tap = deferred();
    mocks.deviceTap.mockReturnValue(tap.promise);
    await useLiveVideoStore.getState().start();
    mocks.handler?.({
      method: 'live.video.event',
      params: {
        sessionId: 'live-1',
        type: 'tool_call',
        toolCallId: 'call-click',
        toolName: 'tap_screen',
        arguments: JSON.stringify({ x: 0.2, y: 0.3, button: 'right' }),
      },
    });

    expect(useLiveVideoStore.getState()).toMatchObject({ phase: 'acting', activity: '正在右键点击…' });
    tap.resolve();

    await vi.waitFor(() => expect(mocks.toolResult).toHaveBeenCalled());
    expect(mocks.deviceTap).toHaveBeenCalledWith(
      'device-1',
      0.2,
      0.3,
      expect.stringMatching(/^agent:/),
      'right',
    );
    const result = JSON.parse(String(mocks.toolResult.mock.calls[0]?.[2])) as { status: string; result: string };
    expect(result).toMatchObject({ status: 'unverified', sent: true, changed: null, x: 0.2, y: 0.3 });
    expect(useLiveVideoStore.getState().feedback).toContain('画面无法验证');
    expect(result.result).toContain('右键点击');
    expect(mocks.chat).not.toHaveBeenCalled();
    expect(mocks.releaseAgent).toHaveBeenCalled();
    expect(useLiveVideoStore.getState()).toMatchObject({ phase: 'listening', activity: null });
  });

  it('本地最终转写的停止暂停队列，挂断取消该通话的排队任务', async () => {
    await useLiveVideoStore.getState().start();
    expect((await callLiveTool('delegate_task', { message: '连续点击屏幕', mode: 'queue' })).status).toBe('running');
    expect((await callLiveTool('delegate_task', { message: '打开背包', mode: 'queue' })).status).toBe('queued');
    await vi.waitFor(() => expect(mocks.chat).toHaveBeenCalledOnce());
    const requestId = useChatStore.getState().activeRequestId!;
    useLiveVideoStore.getState().updateUserTranscript({ id: 'local-stop', text: '先停下', final: false });
    expect(mocks.cancelChat).not.toHaveBeenCalled();
    useLiveVideoStore.getState().updateUserTranscript({ id: 'local-stop', text: '先停下', final: true });
    expect(mocks.cancelChat).toHaveBeenCalledExactlyOnceWith(requestId);
    await vi.waitFor(() => expect(useChatStore.getState().busy).toBe(false));
    expect(useChatStore.getState().tasks.queue).toMatchObject([{ paused: true, text: '打开背包' }]);
    expect(useLiveVideoStore.getState().feedback).toBe('任务已停止');
    await useLiveVideoStore.getState().stop();
    expect(useChatStore.getState().tasks.queue).toEqual([]);
    expect(mocks.chat).toHaveBeenCalledOnce();
    expect(mocks.taskOutcome).not.toHaveBeenCalled();
  });

  it('刷新或关闭页面前主动停止当前通话，释放引擎会话', async () => {
    await useLiveVideoStore.getState().start();
    expect(useLiveVideoStore.getState().sessionId).toBe('live-1');
    window.dispatchEvent(new Event('pagehide'));
    expect(mocks.stop).toHaveBeenCalledWith('live-1');
    await useLiveVideoStore.getState().stop();
  });
});
