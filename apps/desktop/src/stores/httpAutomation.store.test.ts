import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import type { AutomationFrame, HttpAutomationDependencies } from '@/lib/ai/http-automation';
import type { AiModelConfig } from '@/stores/aiModels.store';
import type { VoiceRecorderOptions } from '@/lib/voice/recorder';
import type { LiveInputCaption } from '@/lib/voice/live-input-transcription';
import { useHttpAutomationStore } from './httpAutomation.store';
import { useDeviceStore } from './device.store';
import { useAiModelsStore } from './aiModels.store';
import { useChatStore } from './chat.store';
import { useDualBrainStore } from './dualBrain.store';
import { isSpeaking, speakReply } from '@/lib/voice/tts';

interface CaptionOptions {
  recognize: (samples: Float32Array, rate: number) => Promise<string>;
  onUpdate: (caption: LiveInputCaption) => void;
}
interface Notification { method: string; params: Record<string, unknown> }

const mocks = vi.hoisted(() => {
  const frames: Record<string, { index: number; ts: number }> = {};
  return {
    deps: null as HttpAutomationDependencies | null,
    captionOptions: null as CaptionOptions | null,
    recorderOptions: null as VoiceRecorderOptions | null,
    handler: null as ((message: Notification) => void) | null,
    frames,
    hasSession: true, hasMarkup: false,
    composite: vi.fn<(image: string, strokes: readonly unknown[]) => Promise<string>>(),
    createRuntime: vi.fn(), createWriter: vi.fn(),
    submit: vi.fn<(text: string) => Promise<void>>(), pause: vi.fn(), resume: vi.fn<() => Promise<void>>(),
    close: vi.fn<() => Promise<void>>(),
    acceptInstruction: vi.fn(), run: vi.fn<(...args: string[]) => Promise<string>>(),
    writerStop: vi.fn(), drain: vi.fn<() => Promise<void>>(), dispose: vi.fn(),
    consent: vi.fn<(...args: unknown[]) => Promise<boolean>>(),
    delay: vi.fn<(ms: number, signal: AbortSignal) => Promise<void>>(),
    frame: vi.fn<(deviceId: string, index?: number, ts?: number) => Promise<{ image: string; index: number; ts: number }>>(),
    fast: vi.fn(), chat: vi.fn(), stt: vi.fn(), legacyFrame: vi.fn(),
    historyAppend: vi.fn(() => Promise.resolve({ appended: 1, lastId: 1 })), historyRecall: vi.fn(() => Promise.resolve({ events: [], frames: [], text: '' })),
    offEngine: vi.fn(),
    record: vi.fn(), micCancel: vi.fn(), captionStop: vi.fn(), observe: vi.fn(),
    speakReply: vi.fn(() => true), stopSpeaking: vi.fn(), isSpeaking: vi.fn(() => false),
    beginSession: vi.fn(), endSession: vi.fn(), setThinking: vi.fn(), setResult: vi.fn(),
  };
});

vi.mock('@/lib/ai/http-automation', () => ({
  HttpAutomation: class {
    constructor(deps: HttpAutomationDependencies) { mocks.deps = deps; mocks.createRuntime(deps); }
    submit = mocks.submit;
    pause = mocks.pause;
    resume = mocks.resume;
    close = mocks.close;
    speechEnded = vi.fn();
    speaking = vi.fn();
    partial = vi.fn();
  },
  abortableDelay: mocks.delay,
}));
vi.mock('@/lib/ai/live-task-runner', () => ({
  LiveTaskRunner: class {
    constructor(report: unknown, outcome: unknown, options: unknown) { mocks.createWriter(report, outcome, options); }
    acceptInstruction = mocks.acceptInstruction;
    run = mocks.run;
    stop = mocks.writerStop;
    stopAndDrain = mocks.drain;
    dispose = mocks.dispose;
  },
  taskCommand: (text: string) => ({ 停止: 'stop', 暂停: 'pause', 继续: 'resume', 进度: 'status' })[text.trim()] ?? null,
}));
vi.mock('@/lib/ai/ai-chat-once', () => ({ chatOnce: mocks.chat }));
vi.mock('@/lib/ai/egress-consent', () => ({ ensureEgressConsent: mocks.consent }));
vi.mock('@/lib/rpc', () => ({
  liveVideoFrame: mocks.frame,
  automationHistoryAppend: mocks.historyAppend,
  automationHistoryRecall: mocks.historyRecall,
  fetchFrameDataUrl: mocks.legacyFrame,
  aiStt: mocks.stt,
  onEngineNotification: (handler: (message: Notification) => void) => {
    mocks.handler = handler;
    return Promise.resolve(mocks.offEngine);
  },
}));
vi.mock('@/lib/device/screen-markup', () => ({ compositeMarkupJpeg: mocks.composite }));
vi.mock('@/stores/screenMarkup.store', () => ({
  useScreenMarkupStore: { getState: () => ({ strokes: mocks.hasMarkup ? { 'device-1': [{}] } : {} }) },
}));
vi.mock('@/stores/session/access', () => ({
  sessionHandleOrNull: () => mocks.hasSession ? { getState: () => ({ frames: mocks.frames }) } : null,
}));
vi.mock('@/lib/voice/recorder', () => ({ startVoiceRecording: mocks.record }));
vi.mock('@/lib/voice/live-input-transcription', () => ({
  LiveInputTranscript: class {
    constructor(options: CaptionOptions) { mocks.captionOptions = options; }
    observe = mocks.observe;
    stop = mocks.captionStop;
  },
}));
vi.mock('@/lib/voice/config', () => ({
  resolveVoiceConfig: () => ({ ok: true, config: { baseUrl: 'https://speech.example/v1', apiKey: '', model: 'speech', protocol: 'openai', language: 'zh' } }),
}));
vi.mock('@/lib/voice/wav', () => ({ bytesToBase64: () => 'AUDIO', encodeWavPcm16: () => new Uint8Array([0, 1]) }));
vi.mock('@/lib/voice/transcript', () => ({ cleanTranscript: (text: string) => text.trim() }));
vi.mock('@/lib/voice/tts', () => ({
  speakReply: mocks.speakReply, stopSpeaking: mocks.stopSpeaking, isSpeaking: mocks.isSpeaking,
}));
vi.mock('@/stores/voice.store', () => ({ useVoiceStore: { getState: () => ({ speakReplies: true, language: '' }) } }));
vi.mock('@/stores/device.store', async () => {
  const { createStore } = await import('zustand/vanilla');
  return { useDeviceStore: createStore(() => ({ activeId: null as string | null, devices: [] as unknown[] })) };
});
vi.mock('@/stores/chat.store', async () => {
  const { createStore } = await import('zustand/vanilla');
  return { useChatStore: createStore(() => ({ busy: false, permission: 'full' })) };
});
vi.mock('@/stores/aiModels.store', async () => {
  const { createStore } = await import('zustand/vanilla');
  type ModelState = { models: readonly AiModelConfig[]; activeId: string | null; active: () => AiModelConfig | null };
  const store: StoreApi<ModelState> = createStore<ModelState>(() => ({
    models: [], activeId: null,
    active: () => store.getState().models.find((model) => model.id === store.getState().activeId) ?? null,
  }));
  return { useAiModelsStore: store };
});
vi.mock('@/stores/dualBrain.store', async () => {
  const { createStore } = await import('zustand/vanilla');
  const store = createStore(() => ({
    enabled: true, sessionId: null as string | null,
    beginSession: (sessionId: string) => { mocks.beginSession(sessionId); store.setState({ sessionId }); },
    endSession: (sessionId: string | null) => { mocks.endSession(sessionId); store.setState({ sessionId: null }); },
    setThinking: mocks.setThinking, setResult: mocks.setResult,
  }));
  return { useDualBrainStore: store };
});

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: Error) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}
function deps(): HttpAutomationDependencies {
  if (!mocks.deps) throw new Error('runtime dependencies were not captured');
  return mocks.deps;
}
function device(id = 'device-1') {
  return { id, name: id, uri: `Android:///?serial=${id}`, kind: 'android' as const, status: 'connected' as const, resolution: [1080, 1920] as [number, number], fps: 30 };
}
function change(kind: 'permission' | 'device' | 'model'): void {
  if (kind === 'permission') useChatStore.setState({ permission: 'readonly' });
  else if (kind === 'device') useDeviceStore.setState({ activeId: 'device-2', devices: [device('device-2')] });
  else useAiModelsStore.setState({ models: useAiModelsStore.getState().models.map((model) => ({ ...model, model: 'replacement' })) });
}
function assertNoExternalRequest(): void {
  expect(mocks.frame).not.toHaveBeenCalled();
  expect(mocks.fast).not.toHaveBeenCalled();
  expect(mocks.chat).not.toHaveBeenCalled();
  expect(mocks.stt).not.toHaveBeenCalled();
  expect(mocks.record).not.toHaveBeenCalled();
}

beforeEach(async () => {
  await useHttpAutomationStore.getState().stop();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  mocks.deps = null;
  mocks.captionOptions = null;
  mocks.recorderOptions = null;
  mocks.handler = null;
  mocks.frames = { 'device-1': { index: 7, ts: 1000 } };
  mocks.hasSession = true;
  mocks.hasMarkup = false;
  mocks.composite.mockResolvedValue('MARKUP');
  mocks.consent.mockResolvedValue(true);
  mocks.delay.mockResolvedValue();
  mocks.frame.mockResolvedValue({ image: 'data:image/jpeg;base64,LATEST', index: 8, ts: 1000.1 });
  mocks.run.mockResolvedValue('动作已执行');
  mocks.drain.mockResolvedValue();
  mocks.close.mockImplementation(() => mocks.deps?.cancelActions() ?? Promise.resolve());
  mocks.submit.mockResolvedValue();
  mocks.resume.mockResolvedValue();
  mocks.fast.mockResolvedValue({ kind: 'answer', text: '你好' });
  mocks.chat.mockResolvedValue({ kind: 'done', content: '{"task_completed":false,"should_continue":false,"next_action_plan":"等待确认"}' });
  mocks.stt.mockResolvedValue({ text: ' 打开设置 ' });
  mocks.record.mockImplementation((options: VoiceRecorderOptions) => {
    mocks.recorderOptions = options;
    return Promise.resolve({ analyser: null, cancel: mocks.micCancel });
  });
  useDeviceStore.setState({ activeId: 'device-1', devices: [device()] });
  useChatStore.setState({ busy: false, permission: 'full' });
  useAiModelsStore.setState({ models: [{ id: 'vision', label: 'Vision', baseUrl: 'https://vision.example/v1', apiKey: '', model: 'vision-fast' }], activeId: 'vision' });
  useDualBrainStore.setState({ enabled: true, sessionId: null });
  useHttpAutomationStore.setState({ active: false, phase: 'listening', feedback: null, activity: null, transcript: [], liveText: '', listening: false });
});
afterEach(async () => { await useHttpAutomationStore.getState().stop(); vi.restoreAllMocks(); });

describe('HTTP automation setup and egress guards', () => {
  it('starts a typed-only session without microphone, model RPC or legacy frame fetching', async () => {
    await useHttpAutomationStore.getState().start(false);
    expect(useHttpAutomationStore.getState()).toMatchObject({ active: true, listening: false, phase: 'listening' });
    expect(mocks.consent).toHaveBeenCalledWith('https://vision.example/v1', 'screen', 'full', expect.any(AbortSignal));
    expect(mocks.createRuntime).toHaveBeenCalledTimes(1);
    expect(mocks.createWriter).toHaveBeenCalledWith(expect.any(Function), undefined, { delegateTasks: false });
    assertNoExternalRequest();
    expect(mocks.legacyFrame).not.toHaveBeenCalled();
  });

  it('coalesces concurrent starts and preserves one active session', async () => {
    const consent = deferred<boolean>();
    mocks.consent.mockReturnValue(consent.promise);
    const first = useHttpAutomationStore.getState().start(false);
    const second = useHttpAutomationStore.getState().start(false);
    expect(first).toBe(second);
    consent.resolve(true);
    await first;
    await useHttpAutomationStore.getState().start(false);
    expect(mocks.consent).toHaveBeenCalledTimes(1);
    expect(mocks.createRuntime).toHaveBeenCalledTimes(1);
    expect(mocks.beginSession).toHaveBeenCalledTimes(1);
  });

  it.each(['permission', 'device', 'model'] as const)('does not send model/audio data if %s changes during screen consent', async (kind) => {
    const consent = deferred<boolean>();
    mocks.consent.mockReturnValue(consent.promise);
    const starting = useHttpAutomationStore.getState().start(true);
    const rejection = expect(starting).rejects.toThrow('切换');
    change(kind);
    consent.resolve(true);
    await rejection;
    expect(useHttpAutomationStore.getState()).toMatchObject({ active: false, phase: 'error' });
    assertNoExternalRequest();
    expect(mocks.createRuntime).not.toHaveBeenCalled();
  });

  it.each(['permission', 'device', 'model'] as const)('does not open microphone or send audio if %s changes during audio consent', async (kind) => {
    const consent = deferred<boolean>();
    mocks.consent.mockResolvedValueOnce(true).mockReturnValueOnce(consent.promise);
    const starting = useHttpAutomationStore.getState().start(true);
    await flush();
    expect(mocks.consent).toHaveBeenCalledTimes(2);
    change(kind);
    consent.resolve(true);
    await starting;
    expect(useHttpAutomationStore.getState().active).toBe(false);
    assertNoExternalRequest();
  });

  it('stops pending setup without external requests after late consent approval', async () => {
    const consent = deferred<boolean>();
    mocks.consent.mockReturnValue(consent.promise);
    const starting = useHttpAutomationStore.getState().start(true);
    await useHttpAutomationStore.getState().stop();
    consent.resolve(true);
    await starting;
    expect(useHttpAutomationStore.getState().active).toBe(false);
    assertNoExternalRequest();
  });

  it('shows rejected consent as a visible error without creating a session', async () => {
    mocks.consent.mockResolvedValue(false);
    await expect(useHttpAutomationStore.getState().start(false)).rejects.toThrow('未允许');
    expect(useHttpAutomationStore.getState()).toMatchObject({ active: false, phase: 'error', feedback: '未允许向 HTTP 模型发送画面' });
    assertNoExternalRequest();
  });

  it('rejects busy Agent sessions before asking to send data', async () => {
    useChatStore.setState({ busy: true });
    await expect(useHttpAutomationStore.getState().start(false)).rejects.toThrow('其他 AI 会话');
    expect(mocks.consent).not.toHaveBeenCalled();
    assertNoExternalRequest();
  });
});

describe('HTTP atomic capture and post-action freshness', () => {
  it('takes image/index/seconds timestamp from one atomic liveVideoFrame RPC', async () => {
    await useHttpAutomationStore.getState().start(false);
    mocks.frames['device-1'] = { index: 999, ts: 9000 };
    const result = await deps().capture(new AbortController().signal);
    expect(result).toEqual({ dataUrl: 'data:image/jpeg;base64,LATEST', index: 8, ts: 1000.1 });
    expect(mocks.frame).toHaveBeenCalledExactlyOnceWith('device-1', undefined, undefined);
    expect(mocks.legacyFrame).not.toHaveBeenCalled();
  });

  it('passes after.index and after.ts unchanged in seconds, after a settling delay', async () => {
    await useHttpAutomationStore.getState().start(false);
    const signal = new AbortController().signal;
    const after: AutomationFrame = { dataUrl: '', index: 7, ts: 1000 };
    await expect(deps().capture(signal, after)).resolves.toMatchObject({ index: 8, ts: 1000.1 });
    expect(mocks.delay).toHaveBeenCalledExactlyOnceWith(180, signal);
    expect(mocks.frame).toHaveBeenCalledExactlyOnceWith('device-1', 7, 1000);
  });

  it.each([{ index: 7, ts: 1000.1 }, { index: 8, ts: 1000 }, { index: 6, ts: 999 }])('rejects stale post-action frames: $index/$ts', async (frame) => {
    await useHttpAutomationStore.getState().start(false);
    mocks.frame.mockResolvedValue({ image: 'STALE', ...frame });
    await expect(deps().capture(new AbortController().signal, { dataUrl: '', index: 7, ts: 1000 })).rejects.toThrow('没有新画面');
    expect(mocks.fast).not.toHaveBeenCalled();
  });

  it('requires a newer atomic source frame after every action, not a stale screenshot ACK', async () => {
    await useHttpAutomationStore.getState().start(false);
    const now = vi.spyOn(Date, 'now').mockReturnValue(2_000_000);
    const signal = new AbortController().signal;
    const first = await deps().execute('tap_screen', '{"x":0.2,"y":0.3}', signal);
    expect(first).toEqual({ content: '动作已执行', after: { dataUrl: '', index: 7, ts: 2000 } });
    mocks.frame.mockResolvedValueOnce({ image: 'FIRST', index: 8, ts: 2000.1 });
    await expect(deps().capture(signal, first.after)).resolves.toEqual({ dataUrl: 'FIRST', index: 8, ts: 2000.1 });
    mocks.frames['device-1'] = { index: 10, ts: 2000.1 };
    now.mockReturnValue(2_000_200);
    const second = await deps().execute('tap_screen', '{"x":0.4,"y":0.5}', signal);
    expect(second.after).toEqual({ dataUrl: '', index: 10, ts: 2000.2 });
    mocks.frame.mockResolvedValueOnce({ image: 'SECOND', index: 11, ts: 2000.3 });
    await expect(deps().capture(signal, second.after)).resolves.toEqual({ dataUrl: 'SECOND', index: 11, ts: 2000.3 });
    expect(mocks.frame).toHaveBeenNthCalledWith(1, 'device-1', 7, 2000);
    expect(mocks.frame).toHaveBeenNthCalledWith(2, 'device-1', 10, 2000.2);
    expect(mocks.run).toHaveBeenCalledTimes(2);
  });

  it('uses timestamp freshness even if the session source handle is absent', async () => {
    await useHttpAutomationStore.getState().start(false);
    mocks.hasSession = false;
    vi.spyOn(Date, 'now').mockReturnValue(2_000_000);
    await expect(deps().execute('press_key', '{"key":"Enter"}', new AbortController().signal)).resolves.toEqual({
      content: '动作已执行', after: { dataUrl: '', index: -1, ts: 2000 },
    });
  });

  it('does not fetch a frame for an already cancelled request', async () => {
    await useHttpAutomationStore.getState().start(false);
    const controller = new AbortController();
    controller.abort();
    await expect(deps().capture(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.frame).not.toHaveBeenCalled();
  });

  it('rejects capture cancelled while screenshot markup was being composited', async () => {
    await useHttpAutomationStore.getState().start(false);
    mocks.hasMarkup = true;
    const composed = deferred<string>();
    mocks.composite.mockReturnValue(composed.promise);
    const controller = new AbortController();
    const capturing = deps().capture(controller.signal);
    const rejection = expect(capturing).rejects.toMatchObject({ name: 'AbortError' });
    await flush();
    expect(mocks.composite).toHaveBeenCalledTimes(1);
    controller.abort();
    composed.resolve('CANCELLED MARKUP');
    await rejection;
  });

  it('rejects a frame whose session stopped while the RPC was pending', async () => {
    await useHttpAutomationStore.getState().start(false);
    const response = deferred<{ image: string; index: number; ts: number }>();
    mocks.frame.mockReturnValue(response.promise);
    const capturing = deps().capture(new AbortController().signal);
    const rejection = expect(capturing).rejects.toMatchObject({ name: 'AbortError' });
    await useHttpAutomationStore.getState().stop();
    response.resolve({ image: 'LATE', index: 9, ts: 1001 });
    await rejection;
    expect(mocks.fast).not.toHaveBeenCalled();
  });
});

describe('HTTP automation writer, microphone and stopping safety', () => {
  it('injects fast and slow models independently without Agent tools', async () => {
    await useHttpAutomationStore.getState().start(false);
    const input = { goal: '打开设置', frame: { dataUrl: 'FRAME', index: 1, ts: 1 }, timeline: [], signal: new AbortController().signal };
    const execute = vi.fn<(...args: string[]) => Promise<string>>().mockResolvedValue('ok');
    mocks.chat.mockResolvedValueOnce({ kind: 'done', content: 'done "准备就绪"' });
    await deps().fast({ ...input, execute });
    expect(mocks.chat.mock.calls[0]?.[0]).toMatchObject({ automationMode: 'fast', reasoningEffort: 'off', maxTokens: 768 });
    await deps().slow({ ...input, trigger: 'verify' });
    const request = mocks.chat.mock.calls[1]![0] as { reasoningEffort: string; maxTokens: number; messages: unknown[]; tools?: unknown };
    expect(request.reasoningEffort).toBe('low');
    expect(request.maxTokens).toBe(6144);
    expect(request).not.toHaveProperty('tools');
    expect(JSON.stringify(request.messages)).toContain('FRAME');
  });

  it('cancelActions returns and awaits writer.stopAndDrain rather than a fire-and-forget stop', async () => {
    await useHttpAutomationStore.getState().start(false);
    const drained = deferred<void>();
    mocks.drain.mockReturnValue(drained.promise);
    const cancellation = deps().cancelActions();
    expect(cancellation).toBe(drained.promise);
    expect(mocks.drain).toHaveBeenCalledTimes(1);
    drained.resolve();
    await cancellation;
  });

  it.each(['permission', 'device', 'model'] as const)('stops and refuses captured dependencies after %s changes', async (kind) => {
    await useHttpAutomationStore.getState().start(false);
    const session = deps();
    change(kind);
    await flush();
    expect(useHttpAutomationStore.getState().active).toBe(false);
    const signal = new AbortController().signal;
    await expect(session.capture(signal)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(session.execute('tap_screen', '{"x":0.2,"y":0.3}', signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(() => session.fast({ goal: 'old', frame: { dataUrl: 'old', index: 1, ts: 1 }, timeline: [], signal, execute: () => Promise.resolve('ok') })).toThrow();
    await expect(session.slow({ goal: 'old', frame: { dataUrl: 'old', index: 1, ts: 1 }, timeline: [], signal, trigger: 'verify' })).rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.run).not.toHaveBeenCalled();
    assertNoExternalRequest();
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });

  it('disconnecting the active device cancels the session and its writer', async () => {
    await useHttpAutomationStore.getState().start(false);
    useDeviceStore.setState({ devices: [{ ...device(), status: 'idle' }] });
    await flush();
    expect(useHttpAutomationStore.getState().active).toBe(false);
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(mocks.drain).toHaveBeenCalledTimes(1);
  });

  it('never executes an already aborted device request', async () => {
    await useHttpAutomationStore.getState().start(false);
    const controller = new AbortController();
    controller.abort();
    await expect(deps().execute('tap_screen', '{"x":0.2,"y":0.3}', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('stops the writer when an in-flight action request is aborted', async () => {
    await useHttpAutomationStore.getState().start(false);
    const action = deferred<string>();
    mocks.run.mockReturnValue(action.promise);
    const controller = new AbortController();
    const executing = deps().execute('tap_screen', '{"x":0.2,"y":0.3}', controller.signal);
    const rejection = expect(executing).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    expect(mocks.writerStop).toHaveBeenCalledTimes(1);
    action.resolve('late action ACK');
    await rejection;
  });

  it('stop makes the session inactive immediately and waits for writer drainage', async () => {
    await useHttpAutomationStore.getState().start(false);
    const drained = deferred<void>();
    mocks.drain.mockReturnValue(drained.promise);
    let stopped = false;
    const stopping = useHttpAutomationStore.getState().stop().then(() => { stopped = true; });
    await flush();
    expect(useHttpAutomationStore.getState()).toMatchObject({ active: false, listening: false, sessionId: null });
    expect(stopped).toBe(false);
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
    expect(mocks.offEngine).toHaveBeenCalledTimes(1);
    drained.resolve();
    await stopping;
    expect(stopped).toBe(true);
  });

  it('opens one mocked microphone and cleans captions/mic on stop with no late STT egress', async () => {
    await useHttpAutomationStore.getState().start(true);
    expect(useHttpAutomationStore.getState().listening).toBe(true);
    expect(mocks.record).toHaveBeenCalledTimes(1);
    const caption = mocks.captionOptions;
    if (!caption) throw new Error('caption options missing');
    mocks.recorderOptions?.onAudio?.(new Float32Array([0.1]), 16_000);
    expect(mocks.observe).toHaveBeenCalledTimes(1);
    await expect(caption.recognize(new Float32Array([0.1]), 16_000)).resolves.toBe('打开设置');
    expect(mocks.stt).toHaveBeenCalledTimes(1);
    await useHttpAutomationStore.getState().stop();
    await expect(caption.recognize(new Float32Array([0.1]), 16_000)).rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.stt).toHaveBeenCalledTimes(1);
    expect(mocks.micCancel).toHaveBeenCalledTimes(1);
    expect(mocks.captionStop).toHaveBeenCalledTimes(1);
  });

  it('does not hear its own TTS: microphone frames and captions are ignored while speaking and during the echo tail', async () => {
    await useHttpAutomationStore.getState().start(true);
    const caption = mocks.captionOptions;
    if (!caption) throw new Error('caption options missing');
    vi.mocked(isSpeaking).mockReturnValue(true);
    deps().report({ assistant: '你好，我在。' });
    expect(speakReply).toHaveBeenCalledWith('你好，我在。', '');

    mocks.recorderOptions?.onAudio?.(new Float32Array([0.1]), 16_000);
    expect(mocks.observe).not.toHaveBeenCalled();
    caption.onUpdate({ id: 'echo', text: '你好，我在。', final: true });
    expect(mocks.submit).not.toHaveBeenCalled();
    expect(useHttpAutomationStore.getState().liveText).toBe('');

    // The echo tail right after playback ends is still dropped.
    vi.mocked(isSpeaking).mockReturnValue(false);
    caption.onUpdate({ id: 'echo-tail', text: '你好我在', final: true });
    expect(mocks.submit).not.toHaveBeenCalled();

    // After the short guard, normal user speech is delivered again.
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 1000);
    caption.onUpdate({ id: 'user', text: '打开设置', final: true });
    expect(mocks.submit).toHaveBeenCalledWith('打开设置');
    vi.restoreAllMocks();
  });

  it('cancels a microphone opened after stop instead of leaking a late recording session', async () => {
    const opening = deferred<{ analyser: null; cancel: () => void }>();
    mocks.record.mockReturnValue(opening.promise);
    const starting = useHttpAutomationStore.getState().start(true);
    await flush();
    expect(mocks.record).toHaveBeenCalledTimes(1);
    await useHttpAutomationStore.getState().stop();
    opening.resolve({ analyser: null, cancel: mocks.micCancel });
    await starting;
    expect(useHttpAutomationStore.getState()).toMatchObject({ active: false, listening: false, analyser: null });
    expect(mocks.micCancel).toHaveBeenCalledTimes(1);
    expect(mocks.stt).not.toHaveBeenCalled();
  });

  it('pauses on safety stop or matching interrupt and ignores unrelated devices', async () => {
    await useHttpAutomationStore.getState().start(false);
    mocks.handler?.({ method: 'safety.interrupt', params: { deviceId: 'other' } });
    expect(mocks.pause).not.toHaveBeenCalled();
    mocks.handler?.({ method: 'safety.interrupt', params: { deviceId: 'device-1' } });
    mocks.handler?.({ method: 'safety.stop', params: {} });
    expect(mocks.pause).toHaveBeenCalledTimes(2);
  });

  it('routes goals and pause/resume controls without creating Agent jobs', async () => {
    await useHttpAutomationStore.getState().start(false);
    useHttpAutomationStore.getState().submit(' 打开设置 ');
    useHttpAutomationStore.getState().submit('暂停');
    useHttpAutomationStore.getState().submit('继续');
    await flush();
    expect(mocks.submit).toHaveBeenCalledExactlyOnceWith(' 打开设置 ');
    expect(useHttpAutomationStore.getState().transcript).toEqual([{ role: 'user', text: '打开设置' }]);
    expect(mocks.pause).toHaveBeenCalledTimes(1);
    expect(mocks.resume).toHaveBeenCalledTimes(1);
  });

  it('queues persistent timeline events off the hot path and flushes them on stop', async () => {
    await useHttpAutomationStore.getState().start(false);
    const deps = mocks.deps;
    expect(deps?.history).toBeDefined();
    deps?.history?.append({ kind: 'frame', text: '画面变化', frames: [{ dataUrl: 'data:image/jpeg;base64,AA==', index: 1, ts: 1 }] });
    await flush();
    expect(mocks.historyAppend).toHaveBeenCalledTimes(1);
    const [session, events] = mocks.historyAppend.mock.calls[0] as unknown as [string, unknown[]];
    expect(session).toMatch(/^http-/);
    expect(events[0]).toMatchObject({ kind: 'frame' });
    await useHttpAutomationStore.getState().stop();
  });
});
