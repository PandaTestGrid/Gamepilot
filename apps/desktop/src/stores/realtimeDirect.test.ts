import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveVideoEventPayload } from '@/lib/rpc';
import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { useDeviceStore } from '@/stores/device.store';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useChatStore } from '@/stores/chat.store';
import { useDualBrainStore } from '@/stores/dualBrain.store';
import { useDryRunStore } from '@/stores/dryRun.store';
import { useInputLockStore } from '@/stores/inputLock.store';
import { useScreenMarkupStore } from '@/stores/screenMarkup.store';
import { useAiInkStore } from '@/stores/aiInk.store';
import { recordForegroundTarget, resetForegroundInkState } from '@/lib/ai/foreground-ink';

interface Notification { readonly method: string; readonly params: Record<string, unknown> }
const mocks = vi.hoisted(() => ({
  handlers: new Set<(notification: Notification) => void>(),
  start: vi.fn(), push: vi.fn(), interrupt: vi.fn(), stop: vi.fn(), instruction: vi.fn(),
  continuation: vi.fn(), toolResult: vi.fn(), taskOutcome: vi.fn(), brainNotice: vi.fn(), frame: vi.fn(),
  fetchFrame: vi.fn(), chat: vi.fn(), cancelChat: vi.fn(), stt: vi.fn(), captionStatus: vi.fn(),
  acquire: vi.fn(), release: vi.fn(), cancelControl: vi.fn(), agentTasks: vi.fn(), runStatus: vi.fn(),
  tap: vi.fn(), key: vi.fn(), swipe: vi.fn(), held: vi.fn(), scroll: vi.fn(),
  open: vi.fn(), mediaStop: vi.fn(), interruptOutput: vi.fn(), playPcm: vi.fn(),
  egress: vi.fn(), target: vi.fn(() => Promise.resolve({ target: null })), onChunk: null as ((pcm: string) => void) | null,
}));

vi.mock('@/lib/rpc', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  liveVideoStart: mocks.start, liveVideoPush: mocks.push, liveVideoInterrupt: mocks.interrupt,
  liveVideoStop: mocks.stop, liveVideoInstruction: mocks.instruction, liveVideoContinue: mocks.continuation,
  liveVideoToolResult: mocks.toolResult, liveVideoTaskOutcome: mocks.taskOutcome,
  liveVideoBrainNotice: mocks.brainNotice, liveVideoFrame: mocks.frame, liveVideoTarget: mocks.target, fetchFrameDataUrl: mocks.fetchFrame,
  aiChat: mocks.chat, aiChatCancel: mocks.cancelChat, aiStt: mocks.stt, aiSttLocalStatus: mocks.captionStatus,
  acquireAgentControl: mocks.acquire, releaseAgentControl: mocks.release, cancelAgentControl: mocks.cancelControl,
  agentTasks: mocks.agentTasks, runStatus: mocks.runStatus, deviceTap: mocks.tap, deviceKey: mocks.key,
  deviceSwipe: mocks.swipe, deviceHeldKeys: mocks.held, deviceScroll: mocks.scroll,
  graphGet: vi.fn(() => Promise.resolve({ flow: null })),
  onEngineNotification: (handler: (notification: Notification) => void) => {
    mocks.handlers.add(handler);
    return Promise.resolve(() => mocks.handlers.delete(handler));
  },
}));
vi.mock('@/lib/ai/egress-consent', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), ensureEgressConsent: mocks.egress,
}));
vi.mock('@/lib/voice/live-audio-media', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  openLiveDuplexMedia: mocks.open,
}));
vi.mock('@/lib/window/ai-cursor', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  setAiCursorOwner: vi.fn(), finishPointerSession: vi.fn(), pointerSession: vi.fn(() => null),
}));

const DEVICE = 'android:integration-phone';
const JPEG = 'data:image/jpeg;base64,/9j/2Q==';
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => { resolve = yes; });
  return { promise, resolve };
}
function event(payload: Omit<LiveVideoEventPayload, 'sessionId'>): void {
  const params = { sessionId: 'direct-live', ...payload } as unknown as Record<string, unknown>;
  for (const handler of mocks.handlers) handler({ method: 'live.video.event', params });
}
function call(id: string, toolName: string, args: Record<string, unknown>): void {
  event({ type: 'tool_call', toolCallId: id, toolName, arguments: JSON.stringify(args) });
}
async function reply(id: string): Promise<Record<string, unknown>> {
  await vi.waitFor(() => expect(mocks.toolResult).toHaveBeenCalledWith('direct-live', id, expect.any(String)));
  const invocation = mocks.toolResult.mock.calls.find((args: unknown[]) => args[1] === id);
  return JSON.parse(String(invocation?.[2])) as Record<string, unknown>;
}
async function typedGoal(text = '打开设置并关闭蓝牙'): Promise<void> {
  await useLiveVideoStore.getState().start();
  expect(useLiveVideoStore.getState()).toMatchObject({ active: true, sessionId: 'direct-live', phase: 'listening' });
  useLiveVideoStore.getState().submitInstruction(text);
  await vi.waitFor(() => expect(mocks.instruction).toHaveBeenCalledWith('direct-live', text, '/9j/2Q=='));
}
function expectNoHttpOrAgent(): void {
  expect(mocks.chat).not.toHaveBeenCalled();
  expect(mocks.brainNotice).not.toHaveBeenCalled();
  expect(mocks.taskOutcome).not.toHaveBeenCalled();
  expect(useChatStore.getState().tasks.active).toBeNull();
  expect(useChatStore.getState().tasks.queue).toHaveLength(0);
}

beforeEach(async () => {
  await useLiveVideoStore.getState().stop();
  useChatStore.getState().clear();
  useInputLockStore.getState().clear();
  vi.clearAllMocks();
  window.localStorage.clear();
  useDualBrainStore.setState({ enabled: true, sessionId: null, status: 'idle', decision: null, summary: null, error: null });
  useDeviceStore.setState({ activeId: DEVICE, devices: [{
    id: DEVICE, name: 'Test phone', uri: 'Android:///?serial=integration-phone', kind: 'android',
    status: 'connected', resolution: [1080, 2400], fps: 8,
  }] });
  useAiModelsStore.setState({ models: [{ id: 'http-not-used', label: 'Not used', baseUrl: 'https://unused.invalid', apiKey: '', model: 'unused' }], activeId: 'http-not-used' });
  useChatStore.setState({ permission: 'full', busy: false });
  useDryRunStore.setState({ enabled: false, markers: {} });
  useScreenMarkupStore.setState({ strokes: {} });
  resetForegroundInkState();
  useAiInkStore.getState().clear();
  useLiveVideoStore.setState({
    apiKey: 'test-live-key', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-live-test',
    active: false, phase: 'idle', sessionId: null, analyser: null, outputAnalyser: null,
    taskOwner: null, activity: null, feedback: null, error: null, userText: '', assistantText: '', transcript: [], captionIssue: null,
  });
  mocks.onChunk = null;
  mocks.start.mockResolvedValue({ sessionId: 'direct-live' });
  mocks.push.mockResolvedValue({ ok: true });
  mocks.interrupt.mockResolvedValue({ ok: true });
  mocks.stop.mockResolvedValue({ ok: true });
  mocks.instruction.mockResolvedValue({ ok: true });
  mocks.continuation.mockResolvedValue({ ok: true });
  mocks.toolResult.mockResolvedValue({ ok: true });
  mocks.taskOutcome.mockResolvedValue({ ok: true });
  mocks.brainNotice.mockResolvedValue({ ok: true });
  mocks.frame.mockImplementation((_deviceId: string, afterIndex?: number, afterTs?: number) => Promise.resolve({
    image: JPEG, index: Math.max(1, (afterIndex ?? 0) + 1), ts: Math.max(Date.now() / 1000, afterTs ?? 0) + 0.125,
  }));
  mocks.fetchFrame.mockResolvedValue(JPEG);
  mocks.acquire.mockResolvedValue({ ok: true });
  mocks.release.mockResolvedValue({ ok: true });
  mocks.cancelControl.mockResolvedValue({ ok: true });
  mocks.agentTasks.mockResolvedValue({ tasks: [] });
  mocks.runStatus.mockResolvedValue({ running: false, runningWorkflowRoots: [] });
  mocks.tap.mockResolvedValue({ ok: true });
  mocks.key.mockResolvedValue({ ok: true });
  mocks.swipe.mockResolvedValue({ ok: true });
  mocks.held.mockResolvedValue({ heldKeys: [] });
  mocks.scroll.mockResolvedValue({ ok: true });
  mocks.chat.mockRejectedValue(new Error('HTTP planner must never be called in realtime mode'));
  mocks.cancelChat.mockResolvedValue({ cancelled: true });
  mocks.captionStatus.mockResolvedValue({ models: [{ spec: 'sensevoice:int8', installed: true }], runtimeAvailable: true });
  mocks.stt.mockResolvedValue({ text: '测试指令' });
  mocks.egress.mockResolvedValue(true);
  mocks.open.mockImplementation((onChunk: (pcm: string) => void) => {
    mocks.onChunk = onChunk;
    return Promise.resolve({ analyser: {}, outputAnalyser: {}, stop: mocks.mediaStop, interruptOutput: mocks.interruptOutput, playPcm: mocks.playPcm });
  });
});
afterEach(async () => {
  await useLiveVideoStore.getState().stop();
  useDualBrainStore.setState({ enabled: false, sessionId: null });
  resetForegroundInkState();
  useAiInkStore.getState().clear();
  vi.restoreAllMocks();
});

describe('actual liveVideo.store → RealtimeSession → RealtimeLoop integration', () => {
  it('typed frame/instruction → native FC → ACK → fresh continuation → done without HTTP or Agent', async () => {
    const submit = vi.spyOn(useChatStore.getState(), 'submitTask');
    await typedGoal();
    expect(mocks.start).toHaveBeenCalledWith(expect.objectContaining({ dualBrain: true, deviceKind: 'android', model: 'gemini-live-test' }));
    expect(mocks.frame).toHaveBeenCalledWith(DEVICE, undefined, undefined);
    const ack = deferred<{ ok: boolean }>();
    mocks.toolResult.mockReturnValueOnce(ack.promise);
    call('tap-1', 'tap_screen', { x: 0.25, y: 0.75 });
    event({ type: 'turn_completed' });
    await vi.waitFor(() => expect(mocks.tap).toHaveBeenCalledWith(DEVICE, 0.25, 0.75, expect.any(String), 'left'));
    await reply('tap-1');
    expect(mocks.continuation).not.toHaveBeenCalled();
    ack.resolve({ ok: true });
    await vi.waitFor(() => expect(mocks.continuation).toHaveBeenCalledOnce());
    const continuation = mocks.continuation.mock.calls[0] as unknown[];
    expect(continuation[0]).toBe('direct-live');
    expect(continuation[1]).toBe('/9j/2Q==');
    expect(continuation[2]).toEqual(expect.stringContaining('轮次 1/36'));
    const capture = mocks.frame.mock.calls.at(-1) as [string, number | undefined, number | undefined];
    expect(capture[0]).toBe(DEVICE);
    expect(capture[1]).toBe(-1);
    expect(capture[2]).toBeGreaterThan(0);
    call('done-1', 'done', { text: '完成' });
    await reply('done-1');
    event({ type: 'turn_completed' });
    await vi.waitFor(() => expect(useLiveVideoStore.getState()).toMatchObject({ phase: 'listening', activity: null, feedback: '完成', active: true }));
    expect(mocks.continuation).toHaveBeenCalledOnce();
    expect(submit).not.toHaveBeenCalled();
    expectNoHttpOrAgent();
  });

  it('draw_on_screen marks the overlay, ACKs the tool, and keeps the turn alive for follow-up marks', async () => {
    recordForegroundTarget(DEVICE, { x: 0, y: 0, width: 1000, height: 500 });
    await typedGoal('圈出手机');
    call('ink-1', 'draw_on_screen', { shape: 'circle', cx: 0.5, cy: 0.5, r: 0.1, color: 'amber' });
    expect(await reply('ink-1')).toMatchObject({ status: 'ok', shape: 'circle', marks: 1 });
    expect(useAiInkStore.getState().marks).toHaveLength(1);
    expect(useAiInkStore.getState().marks[0]).toMatchObject({ kind: 'stroke', color: '#ffb547' });
    expect(mocks.tap).not.toHaveBeenCalled();
    event({ type: 'turn_completed' });
    await vi.waitFor(() => expect(mocks.continuation).toHaveBeenCalledOnce());
    call('label-1', 'draw_on_screen', { shape: 'label', x: 0.5, y: 0.4, text: '手机在这里', color: 'amber' });
    expect(await reply('label-1')).toMatchObject({ status: 'ok', shape: 'label', marks: 1 });
    expect(useAiInkStore.getState().marks).toHaveLength(2);
    event({ type: 'turn_completed' });
    await vi.waitFor(() => expect(mocks.continuation).toHaveBeenCalledTimes(2));
    call('done-ink', 'done', { text: '已圈出' });
    await reply('done-ink');
    event({ type: 'turn_completed' });
    await vi.waitFor(() => expect(useLiveVideoStore.getState().phase).toBe('listening'));
    expectNoHttpOrAgent();
  });

  it('say FC displays once and a non-GUI completed turn returns to listening without continuation', async () => {
    await typedGoal('你好');
    call('say-1', 'say', { text: '你好，很高兴见到你。' });
    await reply('say-1');
    event({ type: 'turn_completed' });
    await vi.waitFor(() => expect(useLiveVideoStore.getState().phase).toBe('listening'));
    const spoken = useLiveVideoStore.getState().transcript.filter((entry) => entry.role === 'assistant' && entry.text === '你好，很高兴见到你。');
    expect(spoken).toHaveLength(1);
    expect(mocks.tap).not.toHaveBeenCalled();
    expect(mocks.continuation).not.toHaveBeenCalled();
    expectNoHttpOrAgent();
  });

  it('interrupt cancels old in-flight/queued FC and rejects later operations until a new goal', async () => {
    await typedGoal('旧目标');
    const native = deferred<{ ok: boolean }>();
    mocks.tap.mockReturnValueOnce(native.promise);
    call('in-flight', 'tap_screen', { x: 0.2, y: 0.3 });
    call('queued', 'tap_screen', { x: 0.4, y: 0.5 });
    await vi.waitFor(() => expect(mocks.tap).toHaveBeenCalledOnce());
    useLiveVideoStore.getState().interrupt();
    native.resolve({ ok: true });
    expect(await reply('in-flight')).toMatchObject({ status: 'cancelled' });
    expect(await reply('queued')).toMatchObject({ status: 'cancelled' });
    call('late', 'tap_screen', { x: 0.6, y: 0.7 });
    expect(await reply('late')).toMatchObject({ status: 'cancelled' });
    event({ type: 'turn_completed' });
    expect(mocks.tap).toHaveBeenCalledOnce();
    expect(mocks.continuation).not.toHaveBeenCalled();
    expect(mocks.interrupt).toHaveBeenCalledWith('direct-live');
    expectNoHttpOrAgent();
  });

  it('new typed goal is not sent until the old native writer drains, and the old ACK is cancelled', async () => {
    await typedGoal('旧目标');
    const native = deferred<{ ok: boolean }>();
    mocks.tap.mockReturnValueOnce(native.promise);
    call('old', 'tap_screen', { x: 0.2, y: 0.3 });
    await vi.waitFor(() => expect(mocks.tap).toHaveBeenCalledOnce());
    useLiveVideoStore.getState().submitInstruction('新目标');
    await Promise.resolve();
    expect(mocks.instruction).toHaveBeenCalledTimes(1);
    native.resolve({ ok: true });
    await vi.waitFor(() => expect(mocks.instruction).toHaveBeenCalledWith('direct-live', '新目标', '/9j/2Q=='));
    expect(await reply('old')).toMatchObject({ status: 'cancelled' });
    call('new', 'tap_screen', { x: 0.4, y: 0.5 });
    expect(await reply('new')).toMatchObject({ status: 'ok' });
    expect(mocks.tap).toHaveBeenCalledTimes(2);
    expectNoHttpOrAgent();
  });

  it('Google short PCM chunks reuse video cadence and send an empty image for the second audio unit', async () => {
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    await useLiveVideoStore.getState().start();
    expect(mocks.open.mock.calls[0]?.[2]).toBe(2048);
    mocks.onChunk?.('PCM-FIRST');
    mocks.onChunk?.('PCM-SECOND');
    await vi.waitFor(() => expect(mocks.push).toHaveBeenCalledTimes(2));
    expect(mocks.push).toHaveBeenNthCalledWith(1, 'direct-live', 'PCM-FIRST', '/9j/2Q==');
    expect(mocks.push).toHaveBeenNthCalledWith(2, 'direct-live', 'PCM-SECOND', '');
    expect(mocks.fetchFrame).toHaveBeenCalledOnce();
    expectNoHttpOrAgent();
  });

  it('ModelBest keeps full one-second audio units with a frame on every unit', async () => {
    useLiveVideoStore.setState({ baseUrl: 'https://api.modelbest.cn', model: 'MiniCPM-o-test' });
    await useLiveVideoStore.getState().start();
    expect(mocks.open.mock.calls[0]?.[2]).toBe(16000);
    mocks.onChunk?.('PCM-FIRST');
    mocks.onChunk?.('PCM-SECOND');
    await vi.waitFor(() => expect(mocks.push).toHaveBeenCalledTimes(2));
    expect(mocks.push).toHaveBeenNthCalledWith(1, 'direct-live', 'PCM-FIRST', '/9j/2Q==');
    expect(mocks.push).toHaveBeenNthCalledWith(2, 'direct-live', 'PCM-SECOND', '/9j/2Q==');
    expect(mocks.fetchFrame).toHaveBeenCalledTimes(2);
    expectNoHttpOrAgent();
  });

  it('provider-final speech opens its own direct goal without echoing the same audio as typed input', async () => {
    await useLiveVideoStore.getState().start();
    event({ type: 'user_transcript', text: '返回一下' });
    call('voice-back', 'android_key', { key: 'back' });
    expect(await reply('voice-back')).toMatchObject({ status: 'ok' });
    expect(mocks.key).toHaveBeenCalledWith(DEVICE, 'back', expect.any(String));
    expect(mocks.instruction).not.toHaveBeenCalled();
    expectNoHttpOrAgent();
  });

  it('hallucinated delegate_task cannot create a background task in direct realtime mode', async () => {
    const submit = vi.spyOn(useChatStore.getState(), 'submitTask');
    await typedGoal();
    call('delegate', 'delegate_task', { message: 'do it', mode: 'queue' });
    expect(await reply('delegate')).toMatchObject({ status: 'error' });
    event({ type: 'turn_completed' });
    await vi.waitFor(() => expect(useLiveVideoStore.getState().feedback).toContain('不支持工具'));
    expect(submit).not.toHaveBeenCalled();
    expect(mocks.tap).not.toHaveBeenCalled();
    expect(mocks.continuation).not.toHaveBeenCalled();
    expectNoHttpOrAgent();
  });

  it('failed fresh capture never falls back to a cached frame or falsely completes the goal', async () => {
    await typedGoal('点开设置');
    mocks.frame.mockRejectedValueOnce(new Error('没有新画面'));
    call('tap', 'tap_screen', { x: 0.2, y: 0.3 });
    expect(await reply('tap')).toMatchObject({ status: 'ok' });
    event({ type: 'turn_completed' });
    await vi.waitFor(() => expect(useLiveVideoStore.getState().feedback).toBe('没有新画面'));
    expect(mocks.continuation).not.toHaveBeenCalled();
    expectNoHttpOrAgent();
  });

  it('closed sessions ignore late FC events and do not write to the device', async () => {
    await typedGoal();
    await useLiveVideoStore.getState().stop();
    call('closed-late', 'tap_screen', { x: 0.2, y: 0.3 });
    event({ type: 'turn_completed' });
    await Promise.resolve();
    expect(mocks.tap).not.toHaveBeenCalled();
    expect(mocks.toolResult).not.toHaveBeenCalled();
    expect(mocks.continuation).not.toHaveBeenCalled();
    expect(useLiveVideoStore.getState().active).toBe(false);
    expectNoHttpOrAgent();
  });
});
